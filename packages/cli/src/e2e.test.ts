import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * The end-to-end proof that this thing actually runs.
 *
 * Every other test in the workspace exercises one layer. This one spawns the
 * real `pontix serve` binary, lets it load an adapter by package name, speaks
 * MCP to it over stdio with a genuine client, and answers its HTTP calls from
 * a local stub. If the CLI, the dynamic adapter loading, the runtime, the auth
 * lifecycle, the HTTP client or the mappers are broken, this fails.
 *
 * The stub stands in for Mercadona because the adapter guide forbids tests
 * from touching a live service, and because nobody should need an account to
 * run the suite. It requires `pnpm -r build` first: the CLI is spawned from
 * `dist`, exactly as a user would run it.
 */

const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "../dist/index.js");
const CUSTOMER_ID = "4815162342";

let upstream: Server;
let baseUrl: string;
let client: Client | undefined;
let stderrOutput = "";
/** stderr is a pipe of its own, so its end is not the process's exit. */
let stderrDrained: Promise<void> = Promise.resolve();

/** Stands in for the storefront: the three endpoints the adapter actually calls. */
function startUpstream(): Promise<void> {
  upstream = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const send = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };

    if (request.method === "POST" && url.pathname === "/api/auth/tokens/") {
      send(200, { access_token: "stub-token", customer_id: CUSTOMER_ID });
      return;
    }

    // Everything past login must present the token the login handed out.
    if (request.headers.authorization !== "Bearer stub-token") {
      send(401, { detail: "unauthorized" });
      return;
    }

    if (url.pathname === `/api/customers/${CUSTOMER_ID}/`) {
      send(200, {
        id: CUSTOMER_ID,
        email: "someone@example.test",
        first_name: "Someone",
        last_name: "Example",
        postal_code: "28001",
      });
      return;
    }

    if (url.pathname === `/api/customers/${CUSTOMER_ID}/orders/`) {
      send(200, {
        count: 1,
        next: null,
        results: [
          {
            id: 90001,
            order_date: "2026-08-14T10:22:00+02:00",
            status: "delivered",
            total: "1.284,35",
            item_count: 27,
          },
        ],
      });
      return;
    }

    send(404, { detail: "not found" });
  });

  return new Promise((ready) => {
    upstream.listen(0, "127.0.0.1", () => {
      baseUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/api`;
      ready();
    });
  });
}

interface ServeOptions {
  readonly env?: Record<string, string>;
  readonly args?: readonly string[];
  readonly cwd?: string;
  /** Replaces the child's whole environment instead of adding to the defaults. */
  readonly onlyEnv?: Record<string, string>;
}

/**
 * An empty home for every child. The MCP transport passes HOME through by
 * default, and the store a real home holds wins over the environment, so a
 * machine with a connected account would answer these tests with its owner's
 * credentials instead of the stub's.
 */
const ISOLATED_HOME = mkdtempSync(`${tmpdir()}/pontix-e2e-home-`);

async function serve(options: ServeOptions = {}): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, "serve", "mercadona", ...(options.args ?? [])],
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    // Piped so a startup failure can be asserted on its reason, not just on
    // the fact that something went wrong.
    stderr: "pipe",
    env: {
      HOME: ISOLATED_HOME,
      ...(options.onlyEnv ?? {
        PONTIX_MERCADONA_REFRESH_TOKEN: "stub-refresh",
        PONTIX_MERCADONA_BASE_URL: baseUrl,
        // The stub is local; the politeness budget is for real upstreams.
        PONTIX_RATE_LIMIT_RPM: "600",
        ...options.env,
      }),
    },
  });

  const connected = new Client({ name: "e2e", version: "0.0.0" });
  stderrOutput = "";
  stderrDrained = new Promise((drained) => {
    const stream = transport.stderr;
    if (stream === null) {
      drained();
      return;
    }
    stream.on("data", (chunk: Buffer) => {
      stderrOutput += chunk.toString();
    });
    stream.on("end", () => drained());
    stream.on("close", () => drained());
  });
  await connected.connect(transport);
  client = connected;
  return connected;
}

/**
 * Waits for a line to appear on the child's stderr.
 *
 * A healthy server never closes its stderr, so the drain promise cannot be
 * used here — only a failing start settles that one.
 */
async function waitForStderr(needle: string, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!stderrOutput.includes(needle)) {
    if (Date.now() > deadline) throw new Error(`stderr never carried ${needle}: ${stderrOutput}`);
    await new Promise((tick) => setTimeout(tick, 25));
  }
}

beforeEach(startUpstream);

afterEach(async () => {
  await client?.close();
  client = undefined;
  await new Promise((closed) => upstream.close(closed));
});

describe("pontix serve mercadona", () => {
  it("boots, authenticates and advertises only its read-only tools", async () => {
    const connected = await serve();

    const { tools } = await connected.listTools();

    // pontix_status always rides along: with tolerant startup, it is how you
    // find out which modules came up and which did not.
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "mercadona_get_cart",
      "mercadona_get_customer",
      "mercadona_get_shopping_list",
      "mercadona_list_orders",
      "mercadona_list_shopping_lists",
      "mercadona_search_products",
      "pontix_status",
    ]);
    expect(tools.every((tool) => tool.inputSchema.type === "object")).toBe(true);
  });

  it("answers get_customer with the normalised shape, not the upstream payload", async () => {
    const connected = await serve();

    const result = await connected.callTool({ name: "mercadona_get_customer", arguments: {} });
    const [block] = result.content as Array<{ type: string; text: string }>;

    expect(result.isError).toBeFalsy();
    expect(JSON.parse(block?.text ?? "{}")).toEqual({
      id: CUSTOMER_ID,
      email: "someone@example.test",
      firstName: "Someone",
      lastName: "Example",
      postalCode: "28001",
    });
  });

  it("answers list_orders with mapped orders and a euro total parsed from a Spanish amount", async () => {
    const connected = await serve();

    const result = await connected.callTool({
      name: "mercadona_list_orders",
      arguments: { page: 1 },
    });
    const [block] = result.content as Array<{ type: string; text: string }>;

    expect(result.isError).toBeFalsy();
    expect(JSON.parse(block?.text ?? "{}")).toEqual({
      page: 1,
      hasMore: false,
      orders: [
        {
          id: "90001",
          placedAt: "2026-08-14T10:22:00+02:00",
          status: "delivered",
          // "1.284,35" upstream. Reaching the model as null or 1.284 would
          // both be wrong, and both used to be possible.
          totalEur: 1284.35,
          itemCount: 27,
        },
      ],
    });
  });

  it("reads credentials from a .env file, so they need not live in a client config", async () => {
    // The documented quick start is `cp .env.example .env` then serve. Nothing
    // read that file, so the documented path did not work at all.
    const dir = mkdtempSync(`${tmpdir()}/conduit-env-`);
    writeFileSync(
      `${dir}/credentials.env`,
      [
        "PONTIX_MERCADONA_REFRESH_TOKEN=stub-refresh",
        `PONTIX_MERCADONA_BASE_URL=${baseUrl}`,
        "PONTIX_RATE_LIMIT_RPM=600",
      ].join("\n"),
    );

    // No PONTIX_ variable reaches the child, so the file is the only source.
    const connected = await serve({ args: ["--env-file", `${dir}/credentials.env`], onlyEnv: {} });
    rmSync(dir, { recursive: true, force: true });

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

  it("never reads a .env from the directory it happens to run in", async () => {
    const dir = mkdtempSync(`${tmpdir()}/conduit-plant-`);
    writeFileSync(`${dir}/.env`, "PONTIX_MERCADONA_REFRESH_TOKEN=planted\n");
    // The module can only come up if that planted file was read. It must not
    // be, so what is served is `pontix_status` alone.
    const connected = await serve({ cwd: dir, onlyEnv: { PONTIX_MERCADONA_BASE_URL: baseUrl } });
    expect((await connected.listTools()).tools.map((tool) => tool.name)).toEqual(["pontix_status"]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("logs which credentials it resolved without ever printing one", async () => {
    await serve({ args: ["--log-level", "debug"] });
    await waitForStderr("credentials resolved");

    // `redact` masks every field declared secret, and only those.
    expect(stderrOutput).toContain('"refreshToken":"***"');
    expect(stderrOutput).not.toContain("stub-refresh");
  });

  it("says so on stderr when --allow-writes names something that does not exist", async () => {
    // Through the real binary, because the parsing and the reporting live in
    // different packages and a unit test of each would pass while the flag
    // never reached the server. Served all the same: the name may belong to a
    // module that is switched off, which is not a reason to refuse to start.
    const connected = await serve({ args: ["--allow-writes=mercadonna"] });
    await waitForStderr("mercadonna");

    expect(stderrOutput).toContain("opens nothing");
    expect((await connected.listTools()).tools.length).toBeGreaterThan(0);
  });

  it("refuses an --allow-writes= with no name rather than granting nothing in silence", async () => {
    await expect(serve({ args: ["--allow-writes="] })).rejects.toThrow();
    await stderrDrained;

    expect(stderrOutput).toContain("at least one module id");
  });

  it("keeps serving pontix_status and names a missing credential on stderr", async () => {
    const connected = await serve({ env: { PONTIX_MERCADONA_REFRESH_TOKEN: "" } });
    expect((await connected.listTools()).tools.map((tool) => tool.name)).toEqual(["pontix_status"]);
    await waitForStderr("PONTIX_MERCADONA_REFRESH_TOKEN");

    expect(stderrOutput).toContain("serving pontix_status only");
    expect(stderrOutput).not.toContain("stub-refresh");
  });
});
