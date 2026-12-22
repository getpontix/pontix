import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The point of the whole project, end to end: **one** MCP entry that serves
 * every installed connector.
 *
 * A single `pontix serve` with no module named discovers what is installed and
 * exposes all of it, tools namespaced by module. Adding a service is installing
 * a module, not editing a client's configuration.
 *
 * The last test is the one that makes a single process defensible: a module
 * whose credentials are missing goes unavailable on its own, the rest keep
 * serving, and `pontix_status` says what to fix.
 */

const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "../dist/index.js");

let upstream: Server;
let baseUrl: string;
let client: Client | undefined;
const transports: StdioClientTransport[] = [];

/** One stub answering for the services that accept a base URL. */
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
      PONTIX_RATE_LIMIT_RPM: "600",
      // Pointed at nothing on purpose. `pontix serve` reads the control
      // panel's choice from this path, so without it these tests would read
      // whichever modules the developer happens to have enabled on their own
      // machine — and pass or fail accordingly.
      PONTIX_PANEL_CONFIG: join(tmpdir(), "pontix-tests-no-such-panel.json"),
      // Likewise for the credential store and the key file it would open with:
      // every default path hangs off the home directory, so pointing that at
      // nothing keeps a developer's real store and key out of the run.
      HOME: join(tmpdir(), "pontix-tests-no-such-home"),
      USERPROFILE: join(tmpdir(), "pontix-tests-no-such-home"),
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
  PONTIX_MERCADONA_REFRESH_TOKEN: "stub-refresh",
} as const;

beforeEach(startUpstream);

afterEach(async () => {
  await client?.close();
  client = undefined;
  await Promise.all(transports.splice(0).map((transport) => transport.close()));
  await new Promise((closed) => upstream.close(closed));
});

/**
 * Points Mercadona at the stub, which every spawned server needs. Google
 * Calendar has no base-URL override, so here it stays installed but
 * unconfigured: it is the module that is discovered and goes unavailable.
 */
function bases(): Record<string, string> {
  return { PONTIX_MERCADONA_BASE_URL: `${baseUrl}/api` };
}

describe("pontix serve — one entry, every module", () => {
  it("exposes the tools of every installed module through a single server", async () => {
    const connected = await serveEverything({ ...MERCADONA, ...bases() });

    const { tools } = await connected.listTools();

    // Renfe, Lupa, Fuel, Alsa, iryo, Trainline, idealista, Fotocasa, Tecnoempleo, EURES, Indeed, Glassdoor and MásMóvil (which reads the owner's signed-in browser) need no credential (Lupa's token is optional), so whether
    // they are up depends on their start-up check reaching the real servers,
    // which this test has no stub for. Their tools are covered by the adapters'
    // own tests; here they only have to be left out of a list that must not
    // depend on the network.
    const names = tools
      .map((tool) => tool.name)
      .filter((name) => !name.startsWith("renfe_") && !name.startsWith("lupa_") && !name.startsWith("fuel_") && !name.startsWith("alsa_") && !name.startsWith("iryo_") && !name.startsWith("trainline_") && !name.startsWith("idealista_") && !name.startsWith("fotocasa_") && !name.startsWith("tecnoempleo_") && !name.startsWith("eures_") && !name.startsWith("indeed_") && !name.startsWith("glassdoor_") && !name.startsWith("masmovil_"));
    expect(names.sort()).toEqual([
      "mercadona_get_cart",
      "mercadona_get_customer",
      "mercadona_get_shopping_list",
      "mercadona_list_orders",
      "mercadona_list_shopping_lists",
      "mercadona_search_products",
      "pontix_status",
    ]);
  });

  it("answers a module tool and the status tool over the same connection", async () => {
    const connected = await serveEverything({ ...MERCADONA, ...bases() });

    const customer = await connected.callTool({ name: "mercadona_get_customer", arguments: {} });
    const status = await connected.callTool({ name: "pontix_status", arguments: {} });

    expect(customer.isError).toBeFalsy();
    expect(status.isError).toBeFalsy();
    const read = (result: typeof customer): unknown =>
      JSON.parse((result.content as Array<{ text: string }>)[0]?.text ?? "{}");
    expect(read(customer)).toMatchObject({ id: "42", firstName: "Someone" });
    expect(read(status)).toMatchObject({ modules: expect.any(Array) });
  });

  it("serves only the module named, even when a flag comes first", async () => {
    // Splitting positionals at the first dashed token dropped every id after a
    // flag, so this invocation used to serve EVERY installed module instead.
    const connected = await serveEverything({ ...MERCADONA, ...bases() }, [
      "--rpm",
      "600",
      "mercadona",
    ]);

    const { tools } = await connected.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "mercadona_get_cart",
      "mercadona_get_customer",
      "mercadona_get_shopping_list",
      "mercadona_list_orders",
      "mercadona_list_shopping_lists",
      "mercadona_search_products",
      "pontix_status",
    ]);
  });

  it("keeps serving when one module is not configured, and says which and why", async () => {
    // Google Calendar has no credentials here. Without tolerant startup this would
    // take Mercadona down too, which is the objection to a single process.
    const connected = await serveEverything({ ...MERCADONA, ...bases() });

    const { tools } = await connected.listTools();
    expect(tools.map((tool) => tool.name)).toContain("mercadona_get_customer");
    expect(tools.map((tool) => tool.name)).not.toContain("gcal_list_events");

    const status = await connected.callTool({ name: "pontix_status", arguments: {} });
    const { modules } = JSON.parse(
      (status.content as Array<{ text: string }>)[0]?.text ?? "{}",
    ) as { modules: Array<{ id: string; state: string; problem?: string; credentials: string[] }> };

    expect(modules.find((module) => module.id === "mercadona")?.state).toBe("ready");
    const down = modules.find((module) => module.id === "gcal");
    expect(down?.state).toBe("unavailable");
    // Actionable: it names the variables to go and set.
    expect(down?.credentials).toContain("PONTIX_GCAL_REFRESH_TOKEN");
    expect(down?.problem).toContain("auth_required");
  });
});

describe("a connector that only the module layer has, and that cannot be loaded", () => {
  it("is skipped at start, and the other connectors keep serving", async () => {
    const layer = mkdtempSync(join(tmpdir(), "pontix-broken-layer-"));
    const dir = join(layer, "adapter-brokenlayer@1.0.0");
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "@pontix/adapter-brokenlayer", version: "1.0.0", type: "module" }),
    );
    writeFileSync(join(dir, "dist", "index.js"), `throw new Error("this connector is broken");\n`);
    writeFileSync(join(layer, "active.json"), JSON.stringify({ brokenlayer: "1.0.0" }));

    const connected = await serveEverything({ ...MERCADONA, ...bases(), PONTIX_MODULES_DIR: layer });

    const names = (await connected.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("mercadona_get_customer");
    expect(names.some((name) => name.startsWith("brokenlayer_"))).toBe(false);
  });
});

describe("a working connector that only the module layer has", () => {
  it("stays off after a restart when the panel has recorded no choice", async () => {
    const layer = mkdtempSync(join(tmpdir(), "pontix-layer-only-"));
    const dir = join(layer, "adapter-layerfine@1.0.0");
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "@pontix/adapter-layerfine", version: "1.0.0", type: "module" }),
    );
    writeFileSync(
      join(dir, "dist", "index.js"),
      `export default { id: "layerfine", displayName: "L", credentials: { fields: [] }, tools: [], createSession: async () => ({ healthcheck: async () => {}, close: async () => {} }) };\n`,
    );
    writeFileSync(join(layer, "active.json"), JSON.stringify({ layerfine: "1.0.0" }));

    const connected = await serveEverything({ ...MERCADONA, ...bases(), PONTIX_MODULES_DIR: layer });

    const status = await connected.callTool({ name: "pontix_status", arguments: {} });
    const { modules } = JSON.parse(
      (status.content as Array<{ text: string }>)[0]?.text ?? "{}",
    ) as { modules: Array<{ id: string }> };
    expect(modules.map((module) => module.id)).toContain("mercadona");
    expect(modules.map((module) => module.id)).not.toContain("layerfine");
  });
});

describe("the control panel's switch actually decides what runs", () => {
  /** Writes a panel config the way the panel writes one. */
  function choose(enabled: readonly string[]): string {
    const path = join(mkdtempSync(join(tmpdir(), "conduit-choice-")), "panel.json");
    writeFileSync(path, JSON.stringify({ enabled }, null, 2));
    return path;
  }

  it("serves only the module that was enabled, out of those installed", async () => {
    // The whole point of the panel. Before this the switch wrote a file that
    // nothing read, so toggling a module changed nothing at all.
    const connected = await serveEverything({
      ...MERCADONA,
      ...bases(),
      PONTIX_PANEL_CONFIG: choose(["mercadona"]),
    });

    const names = (await connected.listTools()).tools.map((tool) => tool.name);

    expect(names.some((name) => name.startsWith("mercadona_"))).toBe(true);
    const status = await connected.callTool({ name: "pontix_status", arguments: {} });
    const { modules } = JSON.parse(
      (status.content as Array<{ text: string }>)[0]?.text ?? "{}",
    ) as { modules: Array<{ id: string }> };
    // gcal is installed but was not chosen, so it is not even attempted.
    expect(modules.map((module) => module.id)).not.toContain("gcal");
  });

  it("serves everything when no choice has been recorded", async () => {
    // Nobody using the panel should be forced into it: with no file, the hub
    // behaves as it did before the panel existed.
    const connected = await serveEverything({ ...MERCADONA, ...bases() });

    const names = (await connected.listTools()).tools.map((tool) => tool.name);

    expect(names.some((name) => name.startsWith("mercadona_"))).toBe(true);
    const status = await connected.callTool({ name: "pontix_status", arguments: {} });
    const { modules } = JSON.parse(
      (status.content as Array<{ text: string }>)[0]?.text ?? "{}",
    ) as { modules: Array<{ id: string }> };
    // Nothing chosen means everything installed is attempted.
    expect(modules.map((module) => module.id)).toContain("gcal");
  });

  it("serves no module, only the status tool, for an empty choice", async () => {
    // An empty list used to stop the server from starting. It is a valid
    // choice now: the server stays up so that switching a module on in the
    // panel is enough, with nothing to reconnect.
    const connected = await serveEverything({
      ...MERCADONA,
      ...bases(),
      PONTIX_PANEL_CONFIG: choose([]),
    });

    const names = (await connected.listTools()).tools.map((tool) => tool.name);

    expect(names).toEqual(["pontix_status"]);
  });

  it("follows the panel's switch while it runs, without a reconnect", async () => {
    const config = choose([]);
    const connected = await serveEverything({ ...MERCADONA, ...bases(), PONTIX_PANEL_CONFIG: config });
    let notified = 0;
    connected.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      notified += 1;
    });
    const names = async (): Promise<string[]> => (await connected.listTools()).tools.map((tool) => tool.name);

    writeFileSync(config, JSON.stringify({ enabled: ["mercadona"] }, null, 2));
    await vi.waitFor(async () => expect(await names()).toContain("mercadona_get_customer"), {
      timeout: 10_000,
      interval: 250,
    });
    expect(notified).toBeGreaterThan(0);
    const customer = await connected.callTool({ name: "mercadona_get_customer", arguments: {} });
    expect(customer.isError).toBeFalsy();

    writeFileSync(config, JSON.stringify({ enabled: [] }, null, 2));
    await vi.waitFor(async () => expect(await names()).toEqual(["pontix_status"]), {
      timeout: 10_000,
      interval: 250,
    });
  }, 30_000);

  it("keeps a named module whatever the panel says afterwards", async () => {
    const config = choose(["gcal"]);
    const connected = await serveEverything(
      { ...MERCADONA, ...bases(), PONTIX_PANEL_CONFIG: config },
      ["mercadona"],
    );

    writeFileSync(config, JSON.stringify({ enabled: [] }, null, 2));
    // Longer than a poll, so a watcher that was running would have acted.
    await new Promise((done) => setTimeout(done, 5_000));

    const names = (await connected.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("mercadona_get_customer");
  }, 15_000);

  it("lets a named module override the panel, as the escape hatch", async () => {
    // When the panel is wrong or unavailable, the command line still wins.
    const connected = await serveEverything(
      { ...MERCADONA, ...bases(), PONTIX_PANEL_CONFIG: choose(["gcal"]) },
      ["mercadona"],
    );

    const names = (await connected.listTools()).tools.map((tool) => tool.name);

    expect(names.some((name) => name.startsWith("mercadona_"))).toBe(true);
  });
});
