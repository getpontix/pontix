import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerAccountStore, ownerAccountPath } from "./owner-account.js";
import { createPanel } from "./server.js";
import { generateSetupCode } from "./setup.js";

/**
 * First-run setup over HTTP. The things worth pinning are the ones that fail
 * quietly: a wrong code that still costs scrypt work, a window that reopens when
 * a file is deleted, a code that keeps working after the account exists.
 */

const PASSWORD = "correct horse battery";
let dir: string;
let configPath: string;
let store: OwnerAccountStore;
let panels: Array<{ server: { close(done: () => void): void } }> = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-setup-"));
  configPath = join(dir, "panel.json");
  store = new OwnerAccountStore(ownerAccountPath(configPath));
  panels = [];
});

afterEach(async () => {
  await Promise.all(panels.map((panel) => new Promise((done) => panel.server.close(() => done(undefined)))));
  rmSync(dir, { recursive: true, force: true });
});

interface Started {
  readonly base: string;
  readonly code: () => string | undefined;
}

async function start(extra: Record<string, unknown> = {}): Promise<Started> {
  const panel = createPanel({
    configPath,
    ownerAccount: store,
    sources: { cli: "unused", envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
    port: 0,
    updates: null,
    ...extra,
  });
  panels.push(panel);
  const address = await panel.listen();
  return { base: `http://127.0.0.1:${address.port}`, code: panel.setupCode };
}

function post(base: string, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function session(base: string, cookie?: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${base}/api/session`, { headers: cookie === undefined ? {} : { cookie } });
  return (await response.json()) as Record<string, unknown>;
}

const cookieOf = (response: Response): string => (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

describe("the setup code", () => {
  it("has 100 bits in readable groups from an alphabet without look-alikes, and differs each time", () => {
    const code = generateSetupCode();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){4}$/);
    expect(new Set(Array.from({ length: 50 }, generateSetupCode)).size).toBe(50);
  });

  it("is new at every start", async () => {
    const one = await start();
    const two = await start();
    expect(one.code()).toBeDefined();
    expect(one.code()).not.toBe(two.code());
  });

  it("exists only while the panel waits for its owner", async () => {
    await store.create("Ana", PASSWORD);
    const { code } = await start();
    expect(code()).toBeUndefined();
  });
});

describe("POST /api/setup", () => {
  it("creates the account, signs the owner in with the login cookie and ends setup for good", async () => {
    const { base, code } = await start();
    const given = code() as string;
    expect(await session(base)).toEqual({ signedIn: false, door: "setup" });

    const response = await post(base, "/api/setup", { code: given, username: "Ana", password: PASSWORD });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { signedIn: boolean; token: string };
    expect(body.signedIn).toBe(true);
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    expect(body.token).toBe(cookieOf(response).split("=")[1]);

    expect(store.read().state).toBe("valid");
    const after = await session(base, cookieOf(response));
    expect(after).toMatchObject({ signedIn: true, door: "account" });
    // The code is discarded: it is not reported, and it opens nothing.
    expect(code()).toBeUndefined();
    const again = await post(base, "/api/setup", { code: given, username: "Eve", password: PASSWORD });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "already_set_up" });
    expect(JSON.stringify(await session(base))).not.toContain("Ana");
  });

  it("accepts the code in any case, with spaces or dashes, and look-alike letters", async () => {
    const { base, code } = await start();
    const loose = (code() as string).toLowerCase().replace(/-/g, "  ").replace(/0/g, "o").replace(/1/g, "l");
    const response = await post(base, "/api/setup", { code: loose, username: "Ana", password: PASSWORD });
    expect(response.status).toBe(200);
  });

  it("answers a wrong code 401 after the same delay as a wrong passphrase, and leaves setup open", async () => {
    const { base, code } = await start();
    const started = Date.now();
    const response = await post(base, "/api/setup", { code: "AAAA-AAAA-AAAA-AAAA-AAAA", username: "Ana", password: PASSWORD });
    expect(Date.now() - started).toBeGreaterThanOrEqual(700);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "wrong_setup_code" });
    expect(store.read().state).toBe("absent");
    expect(code()).toBeDefined();
  });

  it("checks the code before it looks at anything else: a wrong code with an invalid password is a wrong code, and no hash is computed", async () => {
    const { base } = await start();
    const create = vi.spyOn(store, "create");
    for (const body of [
      { code: "nope", username: "", password: "short" },
      { username: "Ana", password: "short" },
      { code: 7, username: "Ana", password: PASSWORD },
    ]) {
      const response = await post(base, "/api/setup", body);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "wrong_setup_code" });
    }
    expect(create).not.toHaveBeenCalled();
  });

  it("answers validation with the store's typed code and keeps the code usable", async () => {
    const { base, code } = await start();
    const given = code() as string;
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ username: "", password: PASSWORD }, "username_empty"],
      [{ username: "x".repeat(65), password: PASSWORD }, "username_too_long"],
      [{ username: "Ana", password: "short" }, "password_too_short"],
      [{ username: "Ana", password: "x".repeat(1025) }, "password_too_long"],
      [{ username: "Ana" }, "password_too_short"],
    ];
    for (const [fields, error] of cases) {
      const response = await post(base, "/api/setup", { code: given, ...fields });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error });
    }
    expect(store.read().state).toBe("absent");
    expect((await post(base, "/api/setup", { code: given, username: "Ana", password: PASSWORD })).status).toBe(200);
  });

  it("has exactly one winner when two valid requests race", async () => {
    const { base, code } = await start();
    const given = code() as string;
    const results = await Promise.all([
      post(base, "/api/setup", { code: given, username: "Ana", password: PASSWORD }),
      post(base, "/api/setup", { code: given, username: "Eve", password: "another long password" }),
    ]);
    const statuses = results.map((result) => result.status).sort();
    expect(statuses).toEqual([200, 409]);
    const loser = results.find((result) => result.status === 409) as Response;
    expect(await loser.json()).toEqual({ error: "already_set_up" });
    const read = store.read();
    expect(read.state === "valid" && ["Ana", "Eve"].includes(read.record.username)).toBe(true);
  });

  it("refuses a cross-site or non-JSON request before it looks at the code", async () => {
    const { base, code } = await start();
    const given = code() as string;
    const body = { code: given, username: "Ana", password: PASSWORD };
    const foreign = await post(base, "/api/setup", body, { origin: "http://evil.example" });
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toMatchObject({ error: "origin_not_allowed" });
    const form = await fetch(`${base}/api/setup`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify(body),
    });
    expect(form.status).toBe(415);
    expect(store.read().state).toBe("absent");
    expect(code()).toBe(given);
  });

  it("never puts the password, the hash or the code in a response, a log or the account file's name", async () => {
    const warn = vi.fn();
    const { base, code } = await start({ mcpLogger: { warn } });
    const given = code() as string;
    const wrong = await post(base, "/api/setup", { code: "ZZZZ", username: "Ana", password: PASSWORD });
    const ok = await post(base, "/api/setup", { code: given, username: "Ana", password: PASSWORD });
    const visible = JSON.stringify([await wrong.text(), await ok.text(), warn.mock.calls]);
    for (const secret of [PASSWORD, given, given.replace(/-/g, "")]) expect(visible).not.toContain(secret);
    const file = JSON.parse(readFileSync(ownerAccountPath(configPath), "utf8")) as Record<string, unknown>;
    expect(JSON.stringify(file)).not.toContain(PASSWORD);
  });
});

describe("a panel in setup state", () => {
  it("answers 401 on every route but the page, its assets, icons, the session and setup", async () => {
    const { base } = await start();
    const gets = [
      "/api/modules", "/api/activity", "/api/catalog", "/api/connect", "/api/icons", "/api/updates", "/api/pontix-update",
      "/api/mcp-servers", "/api/files", "/files/telegram/abc", "/oauth/callback?code=x&state=y",
      "/api/human-checks/" + "0".repeat(32),
    ];
    for (const path of gets) {
      const response = await fetch(`${base}${path}`);
      expect(response.status, path).toBe(401);
    }
    const posts = [
      "/api/logout", "/api/modules/demo/enabled", "/api/modules/demo/credentials", "/api/modules/demo/check", "/api/modules/demo/oauth/start",
      "/api/catalog/demo/install", "/api/modules/demo/uninstall", "/api/mcp-servers", "/api/modules/demo/login",
    ];
    for (const path of posts) {
      const response = await post(base, path, {}, { "x-pontix-token": "anything" });
      expect(response.status, path).toBe(401);
    }
    expect((await fetch(`${base}/`)).status).toBe(200);
    expect((await fetch(`${base}/api/session`)).status).toBe(200);
    expect((await fetch(`${base}/app/main.js`)).status).not.toBe(401);
  });

  it("answers a login with the generic 401 and the delay of any wrong answer", async () => {
    const { base } = await start();
    const started = Date.now();
    const response = await post(base, "/api/login", { username: "Ana", password: PASSWORD });
    expect(Date.now() - started).toBeGreaterThanOrEqual(700);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "wrong_credentials" });
  });

  it("ends setup when another process creates the account, and account sign-in works without a restart", async () => {
    const { base, code } = await start();
    expect(code()).toBeDefined();
    await store.create("Ana", PASSWORD);
    expect(await session(base)).toEqual({ signedIn: false, door: "account" });
    expect(code()).toBeUndefined();
    const login = await post(base, "/api/login", { username: "Ana", password: PASSWORD });
    expect(login.status).toBe(200);
  });

  it("does not fall back to setup when the file disappears, so deleting it cannot reopen the claim", async () => {
    const { base, code } = await start();
    const given = code() as string;
    await store.create("Ana", PASSWORD);
    expect(await session(base)).toMatchObject({ door: "account" });
    rmSync(ownerAccountPath(configPath));
    expect(await session(base)).toEqual({ signedIn: false, door: "account" });
    const response = await post(base, "/api/setup", { code: given, username: "Eve", password: PASSWORD });
    expect(response.status).toBe(409);
    expect(store.read().state).toBe("absent");
    expect((await fetch(`${base}/api/modules`)).status).toBe(401);
  });

  it("does not fall back either when the file was valid at start and then deleted", async () => {
    await store.create("Ana", PASSWORD);
    const { base } = await start();
    rmSync(ownerAccountPath(configPath));
    expect(await session(base)).toEqual({ signedIn: false, door: "account" });
    const response = await post(base, "/api/setup", { code: "AAAA-AAAA-AAAA-AAAA-AAAA", username: "Eve", password: PASSWORD });
    expect(response.status).toBe(409);
  });
});

describe("when the claim window closes without a claim", () => {
  it("logs one line with the observed state and how to get setup back", async () => {
    const warn = vi.fn();
    const { base } = await start({ mcpLogger: { warn } });
    writeFileSync(ownerAccountPath(configPath), "{ broken");
    await session(base);
    await session(base);
    const closing = warn.mock.calls.filter((call) => String(call[0]).includes("setup is closed"));
    expect(closing).toHaveLength(1);
    expect(closing[0]?.[0]).toMatch(/restart the panel to open setup again/);
    expect(closing[0]?.[1]).toMatchObject({ path: ownerAccountPath(configPath), state: "invalid: not valid JSON" });
  });

  it("logs the state when another process made a good account", async () => {
    const warn = vi.fn();
    const { base } = await start({ mcpLogger: { warn } });
    await store.create("Ana", PASSWORD);
    await session(base);
    expect(warn.mock.calls.find((call) => String(call[0]).includes("setup is closed"))?.[1]).toMatchObject({ state: "valid" });
  });

  it("has one winner in a race, and logs the closing at most once", async () => {
    const warn = vi.fn();
    const { base, code } = await start({ mcpLogger: { warn } });
    const given = code() as string;
    const both = await Promise.all([
      post(base, "/api/setup", { code: given, username: "Ana", password: PASSWORD }),
      post(base, "/api/setup", { code: given, username: "Eve", password: PASSWORD }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(warn.mock.calls.filter((call) => String(call[0]).includes("setup is closed")).length).toBeLessThanOrEqual(1);
  });

  it("says nothing for a successful claim", async () => {
    const warn = vi.fn();
    const { base, code } = await start({ mcpLogger: { warn } });
    await post(base, "/api/setup", { code: code() as string, username: "Ana", password: PASSWORD });
    await session(base);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("an unusable account file", () => {
  beforeEach(() => writeFileSync(ownerAccountPath(configPath), "secret-looking { broken"));

  it("starts the panel but refuses sign-in and setup, logs the path and reason, and tells the page nothing more than 'account'", async () => {
    const warn = vi.fn();
    const { base, code } = await start({ mcpLogger: { warn } });
    expect(code()).toBeUndefined();
    expect(await session(base)).toEqual({ signedIn: false, door: "account" });

    const setup = await post(base, "/api/setup", { code: "AAAA-AAAA-AAAA-AAAA-AAAA", username: "Ana", password: PASSWORD });
    expect(setup.status).toBe(409);
    expect((await post(base, "/api/login", { username: "Ana", password: PASSWORD })).status).toBe(401);
    expect((await fetch(`${base}/api/modules`)).status).toBe(401);

    expect(warn).toHaveBeenCalledTimes(1);
    const [, meta] = warn.mock.calls[0] as [string, Record<string, unknown>];
    expect(meta).toMatchObject({ path: ownerAccountPath(configPath), state: "invalid: not valid JSON" });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret-looking");
  });

  it("stays locked when the unusable file is removed, until restart", async () => {
    const { base } = await start();
    rmSync(ownerAccountPath(configPath));
    expect(await session(base)).toEqual({ signedIn: false, door: "account" });
    expect((await post(base, "/api/setup", { code: "AAAA-AAAA-AAAA-AAAA-AAAA", username: "Ana", password: PASSWORD })).status).toBe(409);
  });
});

describe("the other front doors are unchanged", () => {
  it("a passphrase install reports 'passphrase', signs in as before and has no setup", async () => {
    const { base, code } = await start({ passphrase: "a-long-passphrase" });
    expect(code()).toBeUndefined();
    expect(await session(base)).toEqual({ signedIn: false, door: "passphrase" });
    const login = await post(base, "/api/login", { passphrase: "a-long-passphrase" });
    expect(login.status).toBe(200);
    expect(await session(base, cookieOf(login))).toMatchObject({ signedIn: true, door: "passphrase" });
    const setup = await post(base, "/api/setup", { code: "x", username: "Ana", password: PASSWORD });
    expect(setup.status).toBe(409);
    expect(await setup.json()).toEqual({ error: "setup_not_available" });
    expect(store.read().state).toBe("absent");
  });

  it("a passphrase wins over an account that exists, exactly as before", async () => {
    await store.create("Ana", PASSWORD);
    const { base } = await start({ passphrase: "a-long-passphrase" });
    expect((await post(base, "/api/login", { username: "Ana", password: PASSWORD })).status).toBe(401);
    expect((await post(base, "/api/login", { passphrase: "a-long-passphrase" })).status).toBe(200);
  });

  it("an open panel reports 'open' and has no setup", async () => {
    const { base, code } = await start({ openAccess: true, ownerAccount: undefined });
    expect(code()).toBeUndefined();
    expect(await session(base)).toMatchObject({ signedIn: true, door: "open" });
    expect((await post(base, "/api/setup", { code: "x", username: "Ana", password: PASSWORD })).status).toBe(409);
    expect((await fetch(`${base}/api/catalog`)).status).not.toBe(401);
  });

  it("an installed account reports 'account'", async () => {
    await store.create("Ana", PASSWORD);
    const { base } = await start();
    expect(await session(base)).toEqual({ signedIn: false, door: "account" });
  });
});

describe("the account door's logger", () => {
  it("is the panel's logger: createPanel hands it to the door, which reports through it", async () => {
    // Without this wiring the door's one diagnostic (the account file went bad)
    // would go nowhere, and the owner could only see a generic 401.
    await store.create("Ana", PASSWORD);
    const warn = vi.fn();
    const { base } = await start({ mcpLogger: { warn } });
    await session(base);
    expect(warn).not.toHaveBeenCalled();
    rmSync(ownerAccountPath(configPath));
    await session(base);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toMatchObject({ path: ownerAccountPath(configPath), state: "missing" });
  });

  it("does not say 'again' about a file this process never saw valid", async () => {
    writeFileSync(ownerAccountPath(configPath), "{ broken");
    const warn = vi.fn();
    const { base } = await start({ mcpLogger: { warn } });
    await session(base);
    rmSync(ownerAccountPath(configPath));
    await store.create("Ana", PASSWORD);
    await session(base);
    const messages = warn.mock.calls.map((call) => String(call[0]));
    expect(messages.some((message) => message.includes("again"))).toBe(false);
    expect(messages.some((message) => message.includes("now usable"))).toBe(true);
  });
});
