import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * The point of the whole project, end to end: **one** MCP entry that serves
 * every installed connector.
 *
 * A single `conduit serve` with no module named discovers what is installed and
 * exposes all of it, tools namespaced by module. Adding a service is installing
 * a module, not editing a client's configuration.
 *
 * The last test is the one that makes a single process defensible: a module
 * whose credentials are missing goes unavailable on its own, the rest keep
 * serving, and `conduit_status` says what to fix.
 */

const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "../dist/index.js");

let upstream: Server;
let baseUrl: string;
let client: Client | undefined;
const transports: StdioClientTransport[] = [];

/** One stub answering for both services; each module only calls its own paths. */
function startUpstream(): Promise<void> {
  upstream = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const json = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };

    // Mercadona: no expiry published, so core recovers reactively.
    if (url.pathname === "/api/auth/tokens/") {
      json(200, { access_token: "merca", customer_id: "42" });
      return;
    }
    if (url.pathname === "/api/customers/42/") {
      json(200, { id: "42", first_name: "Someone", postal_code: "28001" });
      return;
    }

    // Playtomic: an expiry and a renewal endpoint, so core renews first.
    if (url.pathname === "/v3/auth/login") {
      json(200, {
        access_token: "play",
        refresh_token: "r1",
        access_expiration: new Date(Date.now() + 3_600_000).toISOString(),
        user: { id: "player-42" },
      });
      return;
    }
    if (url.pathname === "/v2/users/me") {
      // Real key names, captured from a live /v2/users/me: `user_id`, and no
      // level anywhere — Playtomic publishes that on a different route.
      json(200, { user_id: "player-42", full_name: "Someone Example", gender: "MALE" });
      return;
    }

    json(404, { detail: "not found" });
  });

  return new Promise((ready) => {
    upstream.listen(0, "127.0.0.1", () => {
      baseUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
      ready();
    });
  });
}

/** Serves every installed module unless extra arguments narrow it. */
async function serveEverything(
  env: Record<string, string>,
  args: readonly string[] = [],
): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, "serve", ...args],
    env: {
      CONDUIT_RATE_LIMIT_RPM: "600",
      // Pointed at nothing on purpose. `conduit serve` reads the control
      // panel's choice from this path, so without it these tests would read
      // whichever modules the developer happens to have enabled on their own
      // machine — and pass or fail accordingly.
      CONDUIT_PANEL_CONFIG: join(tmpdir(), "conduit-tests-no-such-panel.json"),
      ...env,
    },
  });

  transports.push(transport);
  const connected = new Client({ name: "e2e-hub", version: "0.0.0" });
  await connected.connect(transport);
  client = connected;
  return connected;
}

const MERCADONA = {
  CONDUIT_MERCADONA_EMAIL: "me@example.test",
  CONDUIT_MERCADONA_PASSWORD: "hunter2",
} as const;

const PLAYTOMIC = {
  CONDUIT_PLAYTOMIC_EMAIL: "me@example.test",
  CONDUIT_PLAYTOMIC_PASSWORD: "hunter2",
} as const;

beforeEach(startUpstream);

afterEach(async () => {
  await client?.close();
  client = undefined;
  await Promise.all(transports.splice(0).map((transport) => transport.close()));
  await new Promise((closed) => upstream.close(closed));
});

/** Points both modules at the one stub, which every spawned server needs. */
function bases(): Record<string, string> {
  return {
    CONDUIT_MERCADONA_BASE_URL: `${baseUrl}/api`,
    CONDUIT_PLAYTOMIC_BASE_URL: baseUrl,
  };
}

describe("conduit serve — one entry, every module", () => {
  it("exposes the tools of every installed module through a single server", async () => {
    const connected = await serveEverything({ ...MERCADONA, ...PLAYTOMIC, ...bases() });

    const { tools } = await connected.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "conduit_status",
      "mercadona_get_customer",
      "mercadona_list_orders",
      "playtomic_get_player",
      "playtomic_list_upcoming_matches",
      "playtomic_search_open_matches",
    ]);
  });

  it("answers tools from two different modules over the same connection", async () => {
    const connected = await serveEverything({ ...MERCADONA, ...PLAYTOMIC, ...bases() });

    const customer = await connected.callTool({ name: "mercadona_get_customer", arguments: {} });
    const player = await connected.callTool({ name: "playtomic_get_player", arguments: {} });

    expect(customer.isError).toBeFalsy();
    expect(player.isError).toBeFalsy();
    const read = (result: typeof customer): unknown =>
      JSON.parse((result.content as Array<{ text: string }>)[0]?.text ?? "{}");
    expect(read(customer)).toMatchObject({ id: "42", firstName: "Someone" });
    expect(read(player)).toMatchObject({ id: "player-42", displayName: "Someone Example" });
  });

  it("serves only the module named, even when a flag comes first", async () => {
    // Splitting positionals at the first dashed token dropped every id after a
    // flag, so this invocation used to serve EVERY installed module instead.
    const connected = await serveEverything({ ...MERCADONA, ...PLAYTOMIC, ...bases() }, [
      "--rpm",
      "600",
      "mercadona",
    ]);

    const { tools } = await connected.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "conduit_status",
      "mercadona_get_customer",
      "mercadona_list_orders",
    ]);
  });

  it("keeps serving when one module is not configured, and says which and why", async () => {
    // Playtomic has no credentials here. Without tolerant startup this would
    // take Mercadona down too, which is the objection to a single process.
    const connected = await serveEverything({ ...MERCADONA, ...bases() });

    const { tools } = await connected.listTools();
    expect(tools.map((tool) => tool.name)).toContain("mercadona_get_customer");
    expect(tools.map((tool) => tool.name)).not.toContain("playtomic_get_player");

    const status = await connected.callTool({ name: "conduit_status", arguments: {} });
    const { modules } = JSON.parse(
      (status.content as Array<{ text: string }>)[0]?.text ?? "{}",
    ) as { modules: Array<{ id: string; state: string; problem?: string; credentials: string[] }> };

    expect(modules.find((module) => module.id === "mercadona")?.state).toBe("ready");
    const down = modules.find((module) => module.id === "playtomic");
    expect(down?.state).toBe("unavailable");
    // Actionable: it names the variables to go and set.
    expect(down?.credentials).toContain("CONDUIT_PLAYTOMIC_PASSWORD");
    expect(down?.problem).toContain("auth_required");
  });
});

describe("the control panel's switch actually decides what runs", () => {
  /** Writes a panel config the way the panel writes one. */
  function choose(enabled: readonly string[]): string {
    const path = join(mkdtempSync(join(tmpdir(), "conduit-choice-")), "panel.json");
    writeFileSync(path, JSON.stringify({ enabled }, null, 2));
    return path;
  }

  it("serves only the module that was enabled, out of two installed", async () => {
    // The whole point of the panel. Before this the switch wrote a file that
    // nothing read, so toggling a module changed nothing at all.
    const connected = await serveEverything({
      ...MERCADONA,
      ...PLAYTOMIC,
      ...bases(),
      CONDUIT_PANEL_CONFIG: choose(["playtomic"]),
    });

    const names = (await connected.listTools()).tools.map((tool) => tool.name);

    expect(names.some((name) => name.startsWith("playtomic_"))).toBe(true);
    expect(names.some((name) => name.startsWith("mercadona_"))).toBe(false);
  });

  it("serves everything when no choice has been recorded", async () => {
    // Nobody using the panel should be forced into it: with no file, the hub
    // behaves as it did before the panel existed.
    const connected = await serveEverything({ ...MERCADONA, ...PLAYTOMIC, ...bases() });

    const names = (await connected.listTools()).tools.map((tool) => tool.name);

    expect(names.some((name) => name.startsWith("playtomic_"))).toBe(true);
    expect(names.some((name) => name.startsWith("mercadona_"))).toBe(true);
  });

  it("refuses an empty choice with a message that says how to fix it", async () => {
    // Asserted on the *message*, not just on failing: with this branch removed
    // the server still fails, because zero modules start — but it fails saying
    // "no module could start", which sends you looking at credentials instead
    // of at the switch you just turned off.
    const failure = await new Promise<string>((done) => {
      execFile(
        process.execPath,
        [CLI, "serve"],
        {
          env: {
            ...MERCADONA,
            ...bases(),
            CONDUIT_PANEL_CONFIG: choose([]),
            CONDUIT_RATE_LIMIT_RPM: "600",
          },
          timeout: 15_000,
        },
        (_error, _stdout, stderr) => done(stderr),
      );
    });

    expect(failure).toContain("No module is enabled");
    // And it must name what is installed, because that is the list you are
    // choosing from.
    expect(failure).toContain("mercadona");
  });

  it("lets a named module override the panel, as the escape hatch", async () => {
    // When the panel is wrong or unavailable, the command line still wins.
    const connected = await serveEverything(
      { ...MERCADONA, ...bases(), CONDUIT_PANEL_CONFIG: choose(["playtomic"]) },
      ["mercadona"],
    );

    const names = (await connected.listTools()).tools.map((tool) => tool.name);

    expect(names.some((name) => name.startsWith("mercadona_"))).toBe(true);
  });
});
