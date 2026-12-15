import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountAuth, PanelAuth } from "./auth.js";
import { OwnerAccountStore, ownerAccountPath } from "./owner-account.js";
import { createPanel } from "./server.js";

/**
 * The account-backed front door over HTTP: one answer for every failure, and a
 * session that dies with the credential it was issued under.
 */

const PASSWORD = "correct horse battery";
let dir: string;
let configPath: string;
let stores: OwnerAccountStore;
let panels: Array<{ server: { close(done: () => void): void } }> = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-owner-login-"));
  configPath = join(dir, "panel.json");
  stores = new OwnerAccountStore(ownerAccountPath(configPath));
  panels = [];
});

afterEach(async () => {
  await Promise.all(panels.map((panel) => new Promise((done) => panel.server.close(() => done(undefined)))));
  rmSync(dir, { recursive: true, force: true });
});

async function start(extra: Record<string, unknown> = {}): Promise<string> {
  const panel = createPanel({
    configPath,
    sources: { cli: "unused", envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
    port: 0,
    ...extra,
  });
  panels.push(panel);
  const address = await panel.listen();
  return `http://127.0.0.1:${address.port}`;
}

async function login(base: string, body: unknown): Promise<Response> {
  return fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function cookieOf(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function signedIn(base: string, cookie: string): Promise<boolean> {
  const response = await fetch(`${base}/api/session`, { headers: { cookie } });
  return ((await response.json()) as { signedIn: boolean }).signedIn;
}

describe("account sign-in", () => {
  beforeEach(async () => {
    await stores.create("Ana", PASSWORD);
  });

  it("signs in with the right username and password", async () => {
    const base = await start({ ownerAccount: stores });
    const response = await login(base, { username: "Ana", password: PASSWORD });

    expect(response.status).toBe(200);
    expect(await signedIn(base, cookieOf(response))).toBe(true);
  });

  it("answers a wrong password, a wrong username and a wrong shape identically", async () => {
    const base = await start({ ownerAccount: stores });
    const bodies = await Promise.all(
      [
        { username: "Ana", password: "not the right password" },
        { username: "Bob", password: PASSWORD },
        { passphrase: PASSWORD },
        {},
      ].map(async (attempt) => {
        const response = await login(base, attempt);
        return { status: response.status, body: await response.text() };
      }),
    );

    for (const answer of bodies) expect(answer).toEqual({ status: 401, body: JSON.stringify({ error: "wrong_credentials" }) });
  });

  it("matches the username case-insensitively", async () => {
    const base = await start({ ownerAccount: stores });

    expect((await login(base, { username: " ANA ", password: PASSWORD })).status).toBe(200);
  });

  it("refuses a request with no session", async () => {
    const base = await start({ ownerAccount: stores });

    expect(await signedIn(base, "")).toBe(false);
  });

  it("signs everyone out when another process changes the password, without a restart", async () => {
    const base = await start({ ownerAccount: stores });
    const cookie = cookieOf(await login(base, { username: "Ana", password: PASSWORD }));
    expect(await signedIn(base, cookie)).toBe(true);

    // A different instance, as the reset CLI would be, in another process.
    await new OwnerAccountStore(ownerAccountPath(configPath)).replacePassword("a brand new password");

    expect(await signedIn(base, cookie)).toBe(false);
    expect((await login(base, { username: "Ana", password: PASSWORD })).status).toBe(401);
    const fresh = await login(base, { username: "Ana", password: "a brand new password" });
    expect(await signedIn(base, cookieOf(fresh))).toBe(true);
  });

  it("refuses sessions and logins once the file is deleted", async () => {
    const base = await start({ ownerAccount: stores });
    const cookie = cookieOf(await login(base, { username: "Ana", password: PASSWORD }));

    rmSync(ownerAccountPath(configPath));

    expect(await signedIn(base, cookie)).toBe(false);
    expect((await login(base, { username: "Ana", password: PASSWORD })).status).toBe(401);
  });

  it("refuses sessions and logins when the file turns corrupt", async () => {
    const base = await start({ ownerAccount: stores });
    const cookie = cookieOf(await login(base, { username: "Ana", password: PASSWORD }));

    writeFileSync(ownerAccountPath(configPath), "{ broken");

    expect(await signedIn(base, cookie)).toBe(false);
    expect((await login(base, { username: "Ana", password: PASSWORD })).status).toBe(401);
  });

  it("does not accept a passphrase-mode cookie for an account session", async () => {
    const keyPath = join(dir, "panel.json.key");
    const passphraseBase = await start({ passphrase: "a-long-enough-passphrase", sessionKeyPath: keyPath });
    const cookie = cookieOf(await login(passphraseBase, { passphrase: "a-long-enough-passphrase" }));
    const accountBase = await start({ ownerAccount: stores, sessionKeyPath: keyPath });

    expect(await signedIn(passphraseBase, cookie)).toBe(true);
    expect(await signedIn(accountBase, cookie)).toBe(false);
  });
});

/** Swaps the last hex digit for a different one, so the result is never the original. */
function tamper(signature: string): string {
  const last = signature.slice(-1);
  return signature.slice(0, -1) + (last === "0" ? "1" : "0");
}

describe("passphrase mode is unchanged", () => {
  const PASSPHRASE = "a-long-enough-passphrase";

  it("keeps wrong_passphrase and rejects the account shape the same way", async () => {
    const base = await start({ passphrase: PASSPHRASE });

    for (const attempt of [{ passphrase: "nope nope nope" }, { username: "Ana", password: PASSWORD }]) {
      const response = await login(base, attempt);
      expect(response.status).toBe(401);
      expect(await response.text()).toBe(JSON.stringify({ error: "wrong_passphrase" }));
    }
  });

  it("wins when an account is also given", async () => {
    await stores.create("Ana", PASSWORD);
    const base = await start({ passphrase: PASSPHRASE, ownerAccount: stores });

    expect((await login(base, { passphrase: PASSPHRASE })).status).toBe(200);
    expect((await login(base, { username: "Ana", password: PASSWORD })).status).toBe(401);
  });

  it("accepts a cookie in today's format signed with the same key", async () => {
    // `<expiresAt>.<hmac-sha256(expiresAt)>`: the format before accounts existed.
    // An upgrade must not sign anyone out.
    const keyPath = join(dir, "panel.json.key");
    const base = await start({ passphrase: PASSPHRASE, sessionKeyPath: keyPath });
    const expiresAt = String(Date.now() + 60_000);
    const signature = createHmac("sha256", readFileSync(keyPath)).update(expiresAt).digest("hex");

    expect(await signedIn(base, `pontix_panel=${expiresAt}.${signature}`)).toBe(true);
    expect(await signedIn(base, `pontix_panel=${expiresAt}.${tamper(signature)}`)).toBe(false);
  });
});

describe("front door robustness", () => {
  it("returns false, not a throw, for a non-ASCII signature of the right character length", () => {
    const door = new PanelAuth("a-long-enough-passphrase");
    const stamp = String(Date.now() + 60_000);

    expect(door.accepts(`${stamp}.${"é".repeat(64)}`)).toBe(false);
  });

  it("logs a change in the account file once, never its contents, and again on recovery", async () => {
    await stores.create("Ana", PASSWORD);
    const warn = vi.fn();
    const door = new AccountAuth(stores, undefined, { warn });
    const file = ownerAccountPath(configPath);

    expect(door.accepts("1.x")).toBe(false);
    expect(warn).not.toHaveBeenCalled();

    writeFileSync(file, "secret-looking { broken");
    door.accepts("1.x");
    door.accepts("1.x");
    expect(warn).toHaveBeenCalledTimes(1);
    const [message, meta] = warn.mock.calls[0] as [string, Record<string, unknown>];
    expect(JSON.stringify([message, meta])).not.toContain("secret-looking");
    expect(meta).toMatchObject({ path: file, state: "invalid: not valid JSON" });

    rmSync(file);
    door.accepts("1.x");
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[1]?.[1]).toMatchObject({ state: "missing" });

    await stores.create("Ana", PASSWORD);
    door.accepts("1.x");
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls[2]?.[1]).toMatchObject({ state: "valid" });
  });
});
