import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OwnerAccountStore, ownerAccountPath } from "./owner-account.js";
import { createPanel } from "./server.js";

/**
 * The first-run guide over HTTP: pending only after a setup, never for an
 * install that existed, kept across a restart, ended for good by one guarded write.
 */

const PASSWORD = "correct horse battery";
let dir: string;
let configPath: string;
let panels: Array<{ server: { close(done: () => void): void } }> = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-guide-route-"));
  configPath = join(dir, "panel.json");
  panels = [];
});
afterEach(async () => {
  await Promise.all(panels.map((panel) => new Promise((done) => panel.server.close(() => done(undefined)))));
  try {
    chmodSync(join(dir, "state"), 0o700);
  } catch {
    /* Only one test makes it read-only. */
  }
  rmSync(dir, { recursive: true, force: true });
});

async function start(extra: Record<string, unknown> = {}) {
  const panel = createPanel({
    configPath,
    sources: { cli: "unused", envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
    port: 0,
    updates: null,
    ...extra,
  });
  panels.push(panel);
  const address = await panel.listen();
  return { base: `http://127.0.0.1:${address.port}`, code: panel.setupCode };
}

const withAccount = () => ({ ownerAccount: new OwnerAccountStore(ownerAccountPath(configPath)) });
const post = (base: string, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const cookieOf = (response: Response): string => (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

async function setUp(base: string, code: string): Promise<{ cookie: string; token: string }> {
  const response = await post(base, "/api/setup", { code, username: "Ana", password: PASSWORD });
  expect(response.status).toBe(200);
  const { token } = (await response.json()) as { token: string };
  return { cookie: cookieOf(response), token };
}

const guide = async (base: string, cookie: string) =>
  (await (await fetch(`${base}/api/guide`, { headers: { cookie } })).json()) as Record<string, unknown>;

describe("GET /api/guide", () => {
  it("answers 401 without a session, like every route behind the gate", async () => {
    const { base } = await start(withAccount());
    expect((await fetch(`${base}/api/guide`)).status).toBe(401);
  });

  it("is pending right after setup, and keeps being pending on reload and after a restart", async () => {
    const first = await start(withAccount());
    const { cookie } = await setUp(first.base, first.code() as string);
    expect(await guide(first.base, cookie)).toMatchObject({ pending: true });
    expect(await guide(first.base, cookie)).toMatchObject({ pending: true });

    // A new process over the same state directory: the sessions survive through the key file.
    const second = await start(withAccount());
    expect(second.code()).toBeUndefined();
    const signedIn = await post(second.base, "/api/login", { username: "Ana", password: PASSWORD });
    expect(await guide(second.base, cookieOf(signedIn))).toMatchObject({ pending: true });
  });

  it("is never pending for an account that already existed", async () => {
    const accounts = new OwnerAccountStore(ownerAccountPath(configPath));
    await accounts.create("Ana", PASSWORD);
    const { base } = await start({ ownerAccount: accounts });
    const signedIn = await post(base, "/api/login", { username: "Ana", password: PASSWORD });
    expect(signedIn.status).toBe(200);
    expect(await guide(base, cookieOf(signedIn))).toEqual({ pending: false });
  });

  it("is never pending with a passphrase", async () => {
    const { base } = await start({ passphrase: "a passphrase of twelve or more" });
    const signedIn = await post(base, "/api/login", { passphrase: "a passphrase of twelve or more" });
    expect(await guide(base, cookieOf(signedIn))).toEqual({ pending: false });
  });

  it("is never pending in open mode", async () => {
    const { base } = await start({ openAccess: true });
    expect(await (await fetch(`${base}/api/guide`)).json()).toEqual({ pending: false });
  });

  it("does not break the panel when the record is corrupt", async () => {
    const accounts = new OwnerAccountStore(ownerAccountPath(configPath));
    await accounts.create("Ana", PASSWORD);
    writeFileSync(join(dir, "first-run-guide.json"), "{{ not json");
    const { base } = await start({ ownerAccount: accounts });
    const signedIn = await post(base, "/api/login", { username: "Ana", password: PASSWORD });
    expect(await guide(base, cookieOf(signedIn))).toEqual({ pending: false });
    expect(await (await fetch(`${base}/api/session`, { headers: { cookie: cookieOf(signedIn) } })).json()).toMatchObject({ signedIn: true });
  });

  it("tells a server that reports clients from one that does not", async () => {
    const first = await start(withAccount());
    const { cookie } = await setUp(first.base, first.code() as string);
    expect(await guide(first.base, cookie)).toEqual({ pending: true, connection: { supported: false } });

    writeFileSync(join(dir, "status.json"), JSON.stringify({ startedAt: 1, updatedAt: 2, pid: 1, modules: [], events: [], clients: { count: 1, lastAt: 42, lastName: "claude-code" } }));
    expect(await guide(first.base, cookie)).toEqual({ pending: true, connection: { supported: true, lastAt: 42, client: "claude-code" } });
  });
});

describe("POST /api/guide/finish", () => {
  it("is refused without the CSRF header, and does not finish anything", async () => {
    const { base, code } = await start(withAccount());
    const { cookie } = await setUp(base, code() as string);
    const refused = await post(base, "/api/guide/finish", {}, { cookie });
    expect(refused.status).toBe(403);
    expect(await guide(base, cookie)).toMatchObject({ pending: true });
    const wrong = await post(base, "/api/guide/finish", {}, { cookie, "x-pontix-token": "nope" });
    expect(wrong.status).toBe(403);
  });

  it("is refused without a session", async () => {
    const { base } = await start(withAccount());
    expect((await post(base, "/api/guide/finish", {})).status).toBe(401);
  });

  it("ends the guide for good: not after a reload, not after a restart", async () => {
    const first = await start(withAccount());
    const { cookie, token } = await setUp(first.base, first.code() as string);
    const done = await post(first.base, "/api/guide/finish", {}, { cookie, "x-pontix-token": token });
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ pending: false });
    expect(await guide(first.base, cookie)).toEqual({ pending: false });

    const second = await start(withAccount());
    const signedIn = await post(second.base, "/api/login", { username: "Ana", password: PASSWORD });
    expect(await guide(second.base, cookieOf(signedIn))).toEqual({ pending: false });
    expect(JSON.parse(readFileSync(join(dir, "first-run-guide.json"), "utf8"))).toEqual({ version: 1, state: "finished" });
  });

  it("is harmless to repeat, and writes nothing for an install that never had a guide", async () => {
    const accounts = new OwnerAccountStore(ownerAccountPath(configPath));
    await accounts.create("Ana", PASSWORD);
    const { base } = await start({ ownerAccount: accounts });
    const signedIn = await post(base, "/api/login", { username: "Ana", password: PASSWORD });
    const { token } = (await signedIn.json()) as { token: string };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const done = await post(base, "/api/guide/finish", {}, { cookie: cookieOf(signedIn), "x-pontix-token": token });
      expect(done.status).toBe(200);
    }
    expect(() => readFileSync(join(dir, "first-run-guide.json"))).toThrow();
  });

  // Root ignores the permission bits this relies on.
  it.skipIf(process.getuid?.() === 0)("says so when it cannot save, instead of claiming it finished", async () => {
    const first = await start({ ...withAccount(), guideFile: join(dir, "state", "guide.json") });
    const { cookie, token } = await setUp(first.base, first.code() as string);
    // The state directory stops being writable: the rename cannot happen.
    chmodSync(join(dir, "state"), 0o500);
    const failed = await post(first.base, "/api/guide/finish", {}, { cookie, "x-pontix-token": token });
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: "guide_not_saved" });
  });
});

describe("setup when the guide cannot be recorded", () => {
  it("still creates the account and signs the owner in", async () => {
    const { base, code } = await start({ ...withAccount(), guideFile: join(dir, "blocked", "deeper", "guide.json") });
    writeFileSync(join(dir, "blocked"), "a file where a directory should be");
    const response = await post(base, "/api/setup", { code: code() as string, username: "Ana", password: PASSWORD });
    expect(response.status).toBe(200);
    expect(await guide(base, cookieOf(response))).toEqual({ pending: false });
  });
});
