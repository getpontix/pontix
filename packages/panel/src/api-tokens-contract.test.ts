import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseApiTokenScope, scopeAllowsAccount, scopeLimitsAccounts, scopeSeesTool, type ApiTokenInfo } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { panelTokenStore } from "./api-tokens-api.js";
import { createPanel } from "./server.js";

/**
 * A token made in the panel is one the runtime's REST check understands, with
 * the reach the owner chose. The panel route and the server share only the
 * file, so this reads it the way the server does: its own store over the file
 * (`verify`, what authenticates a request) and core's scope functions (what the
 * engine's restriction is made of: `restrictionFromScope` only calls them).
 * The runtime package does not export the REST handler, and standing a hub up
 * would need an adapter, which needs a dependency the panel does not have.
 * A drift between what the panel writes and what the server reads would
 * otherwise show up as a token that "works" but reaches too much or nothing.
 */
const PASSPHRASE = "a-long-enough-passphrase";
const INSPECT = {
  modules: [
    {
      id: "shop",
      displayName: "Shop",
      homepage: "https://shop.example",
      sourceKind: "private_api",
      category: "other",
      credentials: [{ name: "token", env: "PONTIX_SHOP_TOKEN", required: true, secret: true, description: "" }],
      tools: [
        { name: "shop_look", readOnly: true, description: "Look." },
        { name: "shop_buy", readOnly: false, description: "Buy." },
      ],
    },
    {
      id: "other",
      displayName: "Other",
      homepage: "https://other.example",
      sourceKind: "private_api",
      category: "other",
      credentials: [{ name: "token", env: "PONTIX_OTHER_TOKEN", required: true, secret: true, description: "" }],
      tools: [{ name: "other_look", readOnly: true, description: "Look." }],
    },
  ],
};

let dir: string;
let panel: string;
let headers: Record<string, string>;
const closers: (() => Promise<void>)[] = [];
let server: ReturnType<typeof panelTokenStore>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pontix-api-tokens-contract-"));
  writeFileSync(join(dir, "pontix.env"), "PONTIX_SHOP_TOKEN=a\nPONTIX_OTHER_TOKEN=b\n");
  writeFileSync(join(dir, "panel.json"), JSON.stringify({ enabled: ["shop", "other"] }));
  const cli = join(dir, "fake-pontix");
  writeFileSync(cli, `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(INSPECT)}\nJSON\n`);
  chmodSync(cli, 0o755);
  const tokensFile = join(dir, "api-tokens.json");

  const { server: panelServer, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: join(dir, "panel.json"),
    apiTokens: panelTokenStore(tokensFile),
    sources: { cli, envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons"), accountsFile: join(dir, "accounts.json") },
    port: 0,
  });
  panel = `http://127.0.0.1:${(await listen()).port}`;
  closers.push(() => new Promise((done) => panelServer.close(() => done())));
  const login = await fetch(`${panel}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ passphrase: PASSPHRASE }) });
  headers = {
    "content-type": "application/json",
    cookie: (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "",
    "x-pontix-token": ((await login.json()) as { token: string }).token,
  };

  // The server's side: its own store over the same file, as `pontix serve` has.
  server = panelTokenStore(tokensFile);
});

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
  rmSync(dir, { recursive: true, force: true });
});

const create = async (body: unknown) =>
  (await (await fetch(`${panel}/api/tokens`, { method: "POST", headers, body: JSON.stringify(body) })).json()) as { secret: string; token: { id: string; scope: unknown } };
const MODULES = { shop: ["look", "buy"], other: ["look"] } as const;
/** The tools the server would show this token: its own `verify`, then the scope check the engine makes per tool. */
const reach = (secret: string): string[] | undefined => {
  const found: ApiTokenInfo | undefined = server.verify(secret);
  if (found === undefined) return undefined;
  return Object.entries(MODULES).flatMap(([id, tools]) => tools.filter((name) => scopeSeesTool(found.scope, id, name)).map((name) => `${id}_${name}`));
};

describe("a token made in the panel, as the server reads it", () => {
  it("with everything chosen reaches every tool, read-only", async () => {
    const { secret } = await create({ name: "all", scope: { modules: "*", writes: false }, expiresInDays: 90 });
    expect(reach(secret)).toEqual(["shop_look", "shop_buy", "other_look"]);
    expect(server.verify(secret)?.scope.writes).toBe(false);
  });

  it("limited to one connector and one tool reaches exactly that", async () => {
    const { secret } = await create({ name: "one", scope: { modules: { shop: { tools: ["look"] } }, writes: false }, expiresInDays: null });
    expect(reach(secret)).toEqual(["shop_look"]);
  });

  it("limited to an account allows that slot and no other; the primary is the empty slot", async () => {
    const { secret } = await create({ name: "acc", scope: { modules: { shop: { accounts: ["@primary"] } }, writes: true }, expiresInDays: null });
    const found = server.verify(secret) as ApiTokenInfo;
    expect(scopeLimitsAccounts(found.scope, "shop")).toBe(true);
    expect(scopeAllowsAccount(found.scope, "shop", "")).toBe(true);
    expect(scopeAllowsAccount(found.scope, "shop", "work")).toBe(false);
    expect(found.scope.writes).toBe(true);
  });

  it("is stored as a scope core reads back unchanged", async () => {
    const { token } = await create({ name: "x", scope: { modules: { shop: { tools: ["look", "look"] }, other: {} }, writes: true }, expiresInDays: 1 });
    expect(parseApiTokenScope(token.scope)).toEqual({ modules: { shop: { tools: ["look"] }, other: {} }, writes: true });
  });

  it("is refused once it expires, and once it is revoked in the panel", async () => {
    const { secret, token } = await create({ name: "gone", scope: { modules: "*", writes: false }, expiresInDays: 1 });
    expect(reach(secret)).toBeDefined();
    // A day and a minute later, as the server's clock would see it.
    const later = panelTokenStore(join(dir, "api-tokens.json"), () => Date.now() + 86_400_000 + 60_000);
    expect(later.verify(secret)).toBeUndefined();

    expect((await fetch(`${panel}/api/tokens/${token.id}`, { method: "DELETE", headers })).status).toBe(200);
    expect(reach(secret)).toBeUndefined();
  });
});
