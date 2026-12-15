import { request } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OwnerAccountStore, ownerAccountPath } from "./owner-account.js";
import { createPanel } from "./server.js";

/**
 * Two things decided by the request: whether the session cookie is Secure when
 * the operator said nothing ("auto"), and whether setup works behind a proxy or
 * a remapped port when the panel is bound to every interface.
 */

const PASSWORD = "correct horse battery";
let dir: string;
let store: OwnerAccountStore;
let panels: Array<{ server: { close(done: () => void): void } }> = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-setup-cookie-"));
  store = new OwnerAccountStore(ownerAccountPath(join(dir, "panel.json")));
  panels = [];
});

afterEach(async () => {
  await Promise.all(panels.map((panel) => new Promise((done) => panel.server.close(() => done(undefined)))));
  rmSync(dir, { recursive: true, force: true });
});

async function start(extra: Record<string, unknown> = {}) {
  const panel = createPanel({
    configPath: join(dir, "panel.json"),
    ownerAccount: store,
    sources: { cli: "unused", envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
    port: 0,
    updates: null,
    ...extra,
  });
  panels.push(panel);
  const address = await panel.listen();
  return { port: address.port, code: panel.setupCode() as string };
}

/** `fetch` cannot set Host, and these tests need to. */
function send(port: number, path: string, headers: Record<string, string>, body: unknown): Promise<{ status: number; cookie: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, method: "POST", headers: { "content-type": "application/json", ...headers } },
      (response) => {
        response.resume();
        response.on("end", () => resolve({ status: response.statusCode ?? 0, cookie: String(response.headers["set-cookie"] ?? "") }));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

const ORIGINS: Array<[string, Record<string, string>, boolean]> = [
  ["http", { origin: "http://pontix.lan" }, false],
  ["https", { origin: "https://pontix.example.com" }, true],
  ["missing", {}, false],
];

describe('secure cookies "auto"', () => {
  for (const [label, headers, secure] of ORIGINS) {
    it(`setup with ${label} Origin ${secure ? "marks" : "does not mark"} the cookie Secure`, async () => {
      const { port, code } = await start({ secureCookies: "auto", host: "0.0.0.0" });
      const host = headers["origin"] === undefined ? `127.0.0.1:${port}` : new URL(headers["origin"]).host;
      const result = await send(port, "/api/setup", { host, ...headers }, { code, username: "Ana", password: PASSWORD });
      expect(result.status).toBe(200);
      expect(/;\s*Secure/i.test(result.cookie)).toBe(secure);
    });

    it(`login with ${label} Origin ${secure ? "marks" : "does not mark"} the cookie Secure`, async () => {
      await store.create("Ana", PASSWORD);
      const { port } = await start({ secureCookies: "auto" });
      const result = await send(port, "/api/login", headers, { username: "Ana", password: PASSWORD });
      expect(result.status).toBe(200);
      expect(/;\s*Secure/i.test(result.cookie)).toBe(secure);
    });
  }

  it("ignores a malformed Origin", async () => {
    await store.create("Ana", PASSWORD);
    const { port } = await start({ secureCookies: "auto" });
    const result = await send(port, "/api/login", { origin: "not a url" }, { username: "Ana", password: PASSWORD });
    expect(result.status).toBe(200);
    expect(/;\s*Secure/i.test(result.cookie)).toBe(false);
  });

  it("is not consulted when the operator decided: true is always Secure, false never", async () => {
    await store.create("Ana", PASSWORD);
    const on = await start({ secureCookies: true });
    expect(/;\s*Secure/i.test((await send(on.port, "/api/login", { origin: "http://x" }, { username: "Ana", password: PASSWORD })).cookie)).toBe(true);
    const off = await start({ secureCookies: false });
    expect(/;\s*Secure/i.test((await send(off.port, "/api/login", { origin: "https://x" }, { username: "Ana", password: PASSWORD })).cookie)).toBe(false);
  });
});

describe("setup on a panel bound to every interface with no public URL", () => {
  // The host a proxy or a port mapping presents is not known to the panel, so
  // only "Origin equals Host" can be enforced. These must work, or a Docker
  // install on a LAN address could never be set up.
  for (const host of ["192.168.1.40:7801", "pontix.lan:9000"]) {
    it(`accepts Host ${host} with a matching Origin`, async () => {
      const { port, code } = await start({ host: "0.0.0.0" });
      const result = await send(port, "/api/setup", { host, origin: `http://${host}` }, { code, username: "Ana", password: PASSWORD });
      expect(result.status).toBe(200);
    });
  }

  it("still refuses an Origin that is not the Host", async () => {
    const { port, code } = await start({ host: "0.0.0.0" });
    const result = await send(port, "/api/setup", { host: "192.168.1.40:7801", origin: "http://evil.example" }, { code, username: "Ana", password: PASSWORD });
    expect(result.status).toBe(403);
  });
});
