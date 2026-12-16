import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { ApiTokenStore, defaultApiTokensPath, hashApiToken } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { panelTokenStore } from "./api-tokens-api.js";
import { createPanel, type PanelOptions } from "./server.js";

/**
 * `/api/tokens`: the owner's way to make, see and revoke the REST API's tokens.
 * The CLI is a script that prints a fixed `inspect`, so no adapter is loaded.
 */
const PASSPHRASE = "a-long-enough-passphrase";

const INSPECT = {
  modules: [
    {
      id: "wallapop",
      displayName: "Wallapop",
      homepage: "https://wallapop.com",
      sourceKind: "private_api",
      category: "marketplace",
      credentials: [{ name: "token", env: "PONTIX_WALLAPOP_TOKEN", required: true, secret: true, description: "" }],
      tools: [
        { name: "wallapop_search_listings", readOnly: true, description: "Search." },
        { name: "wallapop_add_favorite", readOnly: false, description: "Adds a favourite." },
      ],
    },
    {
      id: "solo",
      displayName: "Solo",
      homepage: "https://solo.example",
      sourceKind: "private_api",
      category: "other",
      credentials: [{ name: "token", env: "PONTIX_SOLO_TOKEN", required: true, secret: true, description: "" }],
      tools: [{ name: "solo_post", readOnly: false, description: "Posts." }],
    },
  ],
};

const CONFIG = {
  enabled: ["wallapop"],
  mcpServers: {
    docs: { transport: "stdio", package: "@x/docs", version: "1.0.0", enabled: true, tools: { search: true, hidden: false } },
    off: { transport: "stdio", package: "@x/off", version: "1.0.0", enabled: false, tools: { a: true } },
  },
};

let dir: string;
let base: string;
let close: () => Promise<void>;
let headers: Record<string, string>;
const tokensFile = () => join(dir, "api-tokens.json");

async function start(extra: Partial<PanelOptions> = {}): Promise<void> {
  const cli = join(dir, "fake-pontix");
  writeFileSync(cli, `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(INSPECT)}\nJSON\n`);
  chmodSync(cli, 0o755);
  const { server, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: join(dir, "panel.json"),
    sources: { cli, envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons"), accountsFile: join(dir, "accounts.json") },
    port: 0,
    ...extra,
  });
  const address = await listen();
  base = `http://127.0.0.1:${address.port}`;
  close = () => new Promise((done) => server.close(() => done()));
  const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ passphrase: PASSPHRASE }) });
  const token = ((await login.json()) as { token: string }).token;
  headers = { "content-type": "application/json", cookie: (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "", "x-pontix-token": token };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pontix-api-tokens-"));
  writeFileSync(join(dir, "pontix.env"), "PONTIX_WALLAPOP_TOKEN=a\nPONTIX_WALLAPOP_TOKEN__WORK=b\nPONTIX_SOLO_TOKEN=c\n");
  writeFileSync(join(dir, "panel.json"), JSON.stringify(CONFIG));
  await start();
});

afterEach(async () => {
  await close();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const ALL = { modules: "*", writes: false };
const make = (body: unknown, over: Record<string, string> = headers) =>
  fetch(`${base}/api/tokens`, { method: "POST", headers: over, body: JSON.stringify(body) });
const list = async () => (await fetch(`${base}/api/tokens`, { headers })).json() as Promise<{
  state: string;
  baseUrl: string;
  baseUrlIsDefault: boolean;
  modules: { id: string; kind: string; tools: { name: string; write?: boolean }[]; accounts: { name: string; primary: boolean }[] }[];
  tokens: { id: string; name: string; expired: boolean; expiresAt?: string; scope: unknown; hash?: string }[];
  problems: { path: string; reason: string }[];
  file?: string;
  reason?: string;
}>;

describe("/api/tokens: the door", () => {
  it("needs a session for every method", async () => {
    const bare = { "content-type": "application/json" };
    expect((await fetch(`${base}/api/tokens`)).status).toBe(401);
    expect((await make({ name: "a", scope: ALL, expiresInDays: null }, bare)).status).toBe(401);
    expect((await fetch(`${base}/api/tokens/abc`, { method: "DELETE" })).status).toBe(401);
    expect(existsSync(tokensFile())).toBe(false);
  });

  it("refuses a cookie without the CSRF header, for a create and for a revoke", async () => {
    const { "x-pontix-token": _token, ...cookieOnly } = headers;
    const made = await make({ name: "a", scope: ALL, expiresInDays: null }, cookieOnly as Record<string, string>);
    expect(made.status).toBe(403);
    expect(((await made.json()) as { error: string }).error).toBe("csrf_check_failed");
    const revoked = await fetch(`${base}/api/tokens/abc`, { method: "DELETE", headers: cookieOnly as Record<string, string> });
    expect(revoked.status).toBe(403);
    expect(existsSync(tokensFile())).toBe(false);
  });
});

describe("GET /api/tokens", () => {
  it("says what the form can choose from: modules that are on, each tool by its own name, accounts and external servers", async () => {
    const answer = await list();
    expect(answer.state).toBe("ok");
    expect(answer.tokens).toEqual([]);
    // "solo" is off and "off" is a disabled server: neither is offered.
    expect(answer.modules.map((module) => module.id)).toEqual(["wallapop", "docs"]);
    expect(answer.modules[0]).toMatchObject({
      kind: "connector",
      tools: [
        { name: "search_listings", write: false },
        { name: "add_favorite", write: true },
      ],
    });
    expect(answer.modules[0]?.accounts.map((account) => account.name)).toContain("work");
    expect(answer.modules[0]?.accounts.filter((account) => account.primary)).toHaveLength(1);
    // The server's tools are the ones the owner switched on, and it has no accounts.
    expect(answer.modules[1]).toEqual({ id: "docs", name: "docs", kind: "mcp-server", tools: [{ name: "search" }], accounts: [] });
  });

  it("gives the API's address from the MCP address, or the default when the panel runs alone", async () => {
    expect(await list()).toMatchObject({ baseUrl: "http://127.0.0.1:7800/api/v1", baseUrlIsDefault: true });
    await close();
    await start({ mcp: { url: "https://pontix.example.org/mcp" } });
    expect(await list()).toMatchObject({ baseUrl: "https://pontix.example.org/api/v1", baseUrlIsDefault: false });
  });

  it("never carries a hash or a secret", async () => {
    const made = (await (await make({ name: "a", scope: ALL, expiresInDays: null })).json()) as { secret: string };
    const text = JSON.stringify(await list());
    expect(text).not.toContain(made.secret);
    expect(text).not.toContain(hashApiToken(made.secret));
    expect(text).not.toContain('"hash"');
  });

  it("marks an expired token, and names an entry it could not understand without its content", async () => {
    writeFileSync(
      tokensFile(),
      JSON.stringify({
        version: 1,
        tokens: [
          { id: "old", name: "old", hash: "a".repeat(64), createdAt: "2020-01-01T00:00:00.000Z", expiresAt: "2020-02-01T00:00:00.000Z", scope: ALL },
          { id: "odd", name: "odd", hash: "not a hash", secretLooking: "pontix_supersecret" },
        ],
      }),
    );
    const answer = await list();
    expect(answer.tokens.map((token) => [token.id, token.expired])).toEqual([["old", true]]);
    expect(answer.problems).toHaveLength(1);
    expect(JSON.stringify(answer.problems)).not.toContain("supersecret");
  });

  it("says when the file cannot be read, without its path, and lists nothing", async () => {
    writeFileSync(tokensFile(), "{ not json");
    const answer = await list();
    expect(answer).toMatchObject({ state: "unreadable", file: "api-tokens.json", reason: "not valid JSON", tokens: [] });
    expect(JSON.stringify(answer)).not.toContain(dir);
  });
});

describe("when the connectors cannot be listed", () => {
  const broken = async () => {
    await close();
    // A CLI that fails: `inspect` cannot run, so the module listing throws.
    writeFileSync(join(dir, "broken-cli"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(dir, "broken-cli"), 0o755);
    await start({ sources: { cli: join(dir, "broken-cli"), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons"), accountsFile: join(dir, "accounts.json") } });
  };

  it("still lists the tokens, and says the connectors are unavailable, so a leaked token can be revoked", async () => {
    const made = (await (await make({ name: "leaked", scope: ALL, expiresInDays: null })).json()) as { token: { id: string } };
    await broken();
    const response = await fetch(`${base}/api/tokens`, { headers });
    expect(response.status).toBe(200);
    const answer = (await response.json()) as { tokens: { id: string }[]; modules: unknown[]; modulesUnavailable?: boolean };
    expect(answer.tokens.map((token) => token.id)).toEqual([made.token.id]);
    expect(answer.modules).toEqual([]);
    expect(answer.modulesUnavailable).toBe(true);
    expect((await fetch(`${base}/api/tokens/${made.token.id}`, { method: "DELETE", headers })).status).toBe(200);
  });

  it("keeps refusing to create, with a 503", async () => {
    await broken();
    const response = await make({ name: "a", scope: ALL, expiresInDays: null });
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: string }).error).toBe("modules_unavailable");
  });
});

describe("POST /api/tokens", () => {
  it("makes a token: the secret is in this answer, the file has its hash, and the list never shows it", async () => {
    const response = await make({ name: "  home automation ", scope: { modules: { wallapop: { tools: ["search_listings"], accounts: ["work"] } }, writes: false }, expiresInDays: 90 });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const body = (await response.json()) as { secret: string; token: { id: string; name: string; expiresAt: string; scope: unknown; expired: boolean } };
    expect(body.secret).toMatch(/^pontix_[A-Za-z0-9_-]{43}$/);
    expect(body.token).toMatchObject({ name: "home automation", expired: false, scope: { modules: { wallapop: { tools: ["search_listings"], accounts: ["work"] } }, writes: false } });
    const days = (Date.parse(body.token.expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89.9);
    expect(days).toBeLessThan(90.1);

    const onDisk = readFileSync(tokensFile(), "utf8");
    expect(onDisk).toContain(hashApiToken(body.secret));
    expect(onDisk).not.toContain(body.secret);
    expect(JSON.stringify(await list())).not.toContain(body.secret);
  });

  it("never writes the secret to the log", async () => {
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    }
    const writes = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    });
    const { secret } = (await (await make({ name: "a", scope: ALL, expiresInDays: null })).json()) as { secret: string };
    writes.mockRestore();
    expect(lines.join("\n")).not.toContain(secret);
  });

  it("never expires when the request says null, and keeps the primary account as @primary", async () => {
    const primary = (await list()).modules[0]?.accounts.find((account) => account.primary)?.name as string;
    const body = (await (await make({ name: "a", scope: { modules: { wallapop: { accounts: [primary, primary] } }, writes: true }, expiresInDays: null })).json()) as {
      token: { expiresAt?: string; scope: { modules: { wallapop: { accounts: string[] } }; writes: boolean } };
    };
    expect(body.token.expiresAt).toBeUndefined();
    // Renaming the primary account later neither loses nor moves the scope; repeats are one.
    expect(body.token.scope).toEqual({ modules: { wallapop: { accounts: ["@primary"] } }, writes: true });
  });

  it("refuses what is not exactly a token request, and writes nothing", async () => {
    const good = { name: "a", scope: ALL, expiresInDays: 30 };
    for (const [body, error] of [
      [{ ...good, extra: 1 }, "bad_request"],
      [{ scope: ALL, expiresInDays: 30 }, "bad_name"],
      [{ ...good, name: "" }, "bad_name"],
      [{ ...good, name: "   " }, "bad_name"],
      [{ ...good, name: "x".repeat(81) }, "bad_name"],
      [{ ...good, name: 4 }, "bad_name"],
      [{ name: "a", expiresInDays: 30 }, "bad_scope"],
      [{ ...good, scope: {} }, "bad_scope"],
      [{ ...good, scope: { modules: {}, writes: false } }, "bad_scope"],
      [{ ...good, scope: { modules: "*", writes: "yes" } }, "bad_scope"],
      [{ ...good, scope: { modules: "*", writes: false, extra: true } }, "bad_scope"],
      [{ ...good, scope: { modules: { wallapop: { acounts: ["work"] } }, writes: false } }, "bad_scope"],
      [{ ...good, scope: { modules: { wallapop: { tools: [] } }, writes: false } }, "bad_scope"],
      [{ ...good, scope: { modules: { wallapop: { accounts: [] } }, writes: false } }, "bad_scope"],
      [{ name: "a", scope: ALL }, "bad_expiry"],
      [{ ...good, expiresInDays: 0 }, "bad_expiry"],
      [{ ...good, expiresInDays: 1.5 }, "bad_expiry"],
      [{ ...good, expiresInDays: 4000 }, "bad_expiry"],
      [{ ...good, expiresInDays: "90" }, "bad_expiry"],
    ] as const) {
      const response = await make(body);
      expect([response.status, ((await response.json()) as { error: string }).error], JSON.stringify(body)).toEqual([400, error]);
    }
    expect((await fetch(`${base}/api/tokens`, { method: "POST", headers, body: "not json" })).status).toBe(400);
    expect(existsSync(tokensFile())).toBe(false);
  });

  it("refuses a module, tool or account that is not there now", async () => {
    const scope = (entry: unknown, module = "wallapop") => ({ name: "a", scope: { modules: { [module]: entry }, writes: false }, expiresInDays: 30 });
    for (const [body, error] of [
      [scope({}, "nothing"), "unknown_module"],
      // Installed but switched off, and a disabled server: not offered, so not accepted.
      [scope({}, "solo"), "unknown_module"],
      [scope({}, "off"), "unknown_module"],
      [scope({ tools: ["nope"] }), "unknown_tool"],
      // The name a client sees is not a scope's name.
      [scope({ tools: ["wallapop_search_listings"] }), "unknown_tool"],
      [scope({ accounts: ["ghost"] }), "unknown_account"],
      // An external server has no accounts.
      [scope({ accounts: ["@primary"] }, "docs"), "unknown_account"],
      [scope({ tools: ["hidden"] }, "docs"), "unknown_tool"],
    ] as const) {
      const response = await make(body);
      expect([response.status, ((await response.json()) as { error: string }).error], JSON.stringify(body)).toEqual([404, error]);
    }
    expect(existsSync(tokensFile())).toBe(false);
  });

  it("makes a token for an external server and for its switched-on tool", async () => {
    const response = await make({ name: "docs", scope: { modules: { docs: { tools: ["search"] } }, writes: false }, expiresInDays: 7 });
    expect(response.status).toBe(201);
  });

  it("refuses to make a token over a file it cannot read, and leaves it as it was", async () => {
    writeFileSync(tokensFile(), "{ not json");
    const response = await make({ name: "a", scope: ALL, expiresInDays: null });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; message: string; file: string };
    expect(body).toMatchObject({ error: "tokens_unreadable", file: "api-tokens.json" });
    expect(body.message).not.toContain(dir);
    expect(readFileSync(tokensFile(), "utf8")).toBe("{ not json");
  });

  it("answers 'try again' quickly when another process holds the lock, and changes nothing", async () => {
    await close();
    await start({ apiTokens: panelTokenStore(tokensFile()) });
    const made = (await (await make({ name: "first", scope: ALL, expiresInDays: null })).json()) as { token: { id: string } };
    const before = readFileSync(tokensFile(), "utf8");
    // A lock held by a live process of this machine, fresh: not stale, so a change has to wait.
    writeFileSync(`${tokensFile()}.lock`, `${process.pid}@${hostname()}:abcdef`);

    const started = Date.now();
    const create = await make({ name: "second", scope: ALL, expiresInDays: null });
    const revoke = await fetch(`${base}/api/tokens/${made.token.id}`, { method: "DELETE", headers });
    const elapsed = Date.now() - started;

    for (const response of [create, revoke]) {
      expect(response.status).toBe(503);
      expect(((await response.json()) as { error: string }).error).toBe("tokens_busy");
    }
    // Two short waits, not the CLI's 5 s each: the whole panel stops while one is going on.
    expect(elapsed).toBeLessThan(3000);
    expect(readFileSync(tokensFile(), "utf8")).toBe(before);
    // Reading is never behind the lock.
    expect((await list()).tokens).toHaveLength(1);
  });
});

describe("DELETE /api/tokens/:id", () => {
  it("revokes a token, which then stops being valid, and says so the second time", async () => {
    const store = new ApiTokenStore(tokensFile());
    const made = (await (await make({ name: "a", scope: ALL, expiresInDays: null })).json()) as { secret: string; token: { id: string } };
    expect(store.verify(made.secret)?.id).toBe(made.token.id);

    const first = await fetch(`${base}/api/tokens/${made.token.id}`, { method: "DELETE", headers });
    expect(first.status).toBe(200);
    expect(store.verify(made.secret)).toBeUndefined();
    expect((await list()).tokens).toEqual([]);

    const again = await fetch(`${base}/api/tokens/${made.token.id}`, { method: "DELETE", headers });
    expect(again.status).toBe(404);
    expect(((await again.json()) as { error: string }).error).toBe("no_such_token");
  });

  it("keeps an entry it did not understand when it revokes another", async () => {
    const made = (await (await make({ name: "a", scope: ALL, expiresInDays: null })).json()) as { token: { id: string } };
    const file = JSON.parse(readFileSync(tokensFile(), "utf8")) as { tokens: unknown[] };
    file.tokens.push({ id: "odd", nonsense: true });
    writeFileSync(tokensFile(), JSON.stringify(file));
    await fetch(`${base}/api/tokens/${made.token.id}`, { method: "DELETE", headers });
    expect((JSON.parse(readFileSync(tokensFile(), "utf8")) as { tokens: unknown[] }).tokens).toEqual([{ id: "odd", nonsense: true }]);
  });

  it("refuses over a file it cannot read, and a bad id is no route at all", async () => {
    writeFileSync(tokensFile(), "{ not json");
    const unreadable = await fetch(`${base}/api/tokens/abc`, { method: "DELETE", headers });
    expect(unreadable.status).toBe(409);
    expect(readFileSync(tokensFile(), "utf8")).toBe("{ not json");
    expect((await fetch(`${base}/api/tokens/a%2Fb`, { method: "DELETE", headers })).status).toBe(404);
    expect((await fetch(`${base}/api/tokens/abc`, { method: "PUT", headers })).status).toBe(404);
  });
});

describe("where the panel keeps the tokens", () => {
  it("is the file the server and the CLI resolve, in a container and outside it", () => {
    // The panel passes `defaultApiTokensPath(process.env, home)` (index.ts), as `pontix serve` and `pontix tokens` do.
    const container = { PONTIX_PANEL_CONFIG: "/data/state/panel.json" };
    expect(defaultApiTokensPath(container, "/root")).toBe("/data/state/api-tokens.json");
    expect(defaultApiTokensPath({ ...container, PONTIX_API_TOKENS_FILE: "/x/t.json" }, "/root")).toBe("/x/t.json");
  });

  it("falls back to beside the config when no store is given", async () => {
    const made = await make({ name: "a", scope: ALL, expiresInDays: null });
    expect(made.status).toBe(201);
    expect(existsSync(join(dir, "api-tokens.json"))).toBe(true);
  });
});

describe("GET /api/activity and the tokens", () => {
  it("names the token a call came through while it exists, and only then", async () => {
    const made = (await (await make({ name: "home automation", scope: ALL, expiresInDays: null })).json()) as { secret: string; token: { id: string } };
    const event = (tokenId: string, at: number) => ({ at, module: "fuel", tool: "fuel_search_stations", outcome: "ok", durationMs: 3, via: "rest", tokenId });
    writeFileSync(
      join(dir, "status.json"),
      JSON.stringify({ startedAt: Date.now(), updatedAt: Date.now(), pid: 1, modules: [], events: [event(made.token.id, Date.now()), event("gone0000", Date.now() - 1000)] }),
    );

    const activity = (await (await fetch(`${base}/api/activity`, { headers })).json()) as { tokenNames?: Record<string, string>; events: { via?: string; tokenId?: string }[] };

    expect(activity.events.map((e) => [e.via, e.tokenId])).toEqual([["rest", made.token.id], ["rest", "gone0000"]]);
    // The revoked one has no name to give; the page falls back to its id. No secret or hash anywhere.
    expect(activity.tokenNames).toEqual({ [made.token.id]: "home automation" });
    expect(JSON.stringify(activity)).not.toContain(made.secret);
  });

  it("carries no names when no call came through a token", async () => {
    await make({ name: "a", scope: ALL, expiresInDays: null });
    writeFileSync(join(dir, "status.json"), JSON.stringify({ startedAt: 1, updatedAt: 1, pid: 1, modules: [], events: [{ at: Date.now(), module: "fuel", tool: "fuel_x", outcome: "ok", durationMs: 1 }] }));
    const activity = (await (await fetch(`${base}/api/activity`, { headers })).json()) as Record<string, unknown>;
    expect(activity).not.toHaveProperty("tokenNames");
  });
});
