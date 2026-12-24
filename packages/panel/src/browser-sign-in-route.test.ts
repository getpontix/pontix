import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPanel } from "./server.js";
import type { SignInPageOpener } from "./sign-in-page.js";

/** `POST /api/modules/:id/browser-sign-in` and the `browserSignIn` it reads, against a fake CLI and a fake browser. */

const SITE = "https://app.shop.test";
const API = "https://api.shop.test";

let dir: string;
let closeServer: (() => Promise<void>) | undefined;

function fakeCli(): string {
  const base = { homepage: SITE, sourceKind: "private_api", category: "other", credentials: [], tools: [] };
  const inspect = {
    modules: [
      { ...base, id: "shop", displayName: "Shop", browserOrigins: [SITE, API], browserAuth: { origin: SITE, signInOrigins: ["https://auth.shop.test", "http://bad.test", "https://auth.shop.test/x", "https://sso.shop.test/"] } },
      // An origin that is not one of the declared browserOrigins is not a page to open.
      { ...base, id: "stray", displayName: "Stray", browserOrigins: [API], browserAuth: { origin: SITE } },
      // browserAuth forbids typed credentials: such a declaration is dropped.
      {
        ...base,
        id: "typed",
        displayName: "Typed",
        browserOrigins: [SITE],
        browserAuth: { origin: SITE },
        credentials: [{ name: "token", env: "TOKEN", required: true, secret: true }],
      },
      { ...base, id: "plain", displayName: "Plain" },
    ],
  };
  const path = join(dir, "fake-pontix");
  writeFileSync(path, `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify(inspect)}\nEOF\n`);
  chmodSync(path, 0o755);
  return path;
}

async function boot(options: { cdpUrl?: string; open?: SignInPageOpener; front?: boolean } = {}) {
  const { server, listen } = createPanel({
    ...(options.front === true ? { passphrase: "a-long-enough-passphrase" } : { openAccess: true }),
    configPath: join(dir, "panel.json"),
    sources: { cli: fakeCli(), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
    updates: null,
    // Never the host's Chrome: icons stay off, as in server.test.ts.
    iconFetcher: null,
    port: 0,
    ...(options.cdpUrl === undefined ? {} : { cdpUrl: options.cdpUrl }),
    ...(options.open === undefined ? {} : { signInPageOpener: options.open }),
  });
  const address = await listen();
  const base = `http://127.0.0.1:${address.port}`;
  closeServer = () => new Promise((done) => server.close(() => done()));
  let headers: Record<string, string> = { "content-type": "application/json" };
  if (options.front === true) {
    const response = await fetch(`${base}/api/login`, { method: "POST", headers, body: JSON.stringify({ passphrase: "a-long-enough-passphrase" }) });
    const { token } = (await response.json()) as { token: string };
    headers = { ...headers, cookie: (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "", "x-pontix-token": token };
  }
  return {
    base,
    headers,
    modules: async () =>
      ((await (await fetch(`${base}/api/modules`, { headers })).json()) as { modules: { id: string; browserSignIn?: string }[] }).modules,
    openPage: (id: string) => fetch(`${base}/api/modules/${id}/browser-sign-in`, { method: "POST", headers, body: "{}" }),
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-browser-sign-in-"));
});

afterEach(async () => {
  await closeServer?.();
  closeServer = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("browserSignIn in the module list", () => {
  it("is the browserAuth origin when it is a declared browser origin, and absent otherwise", async () => {
    const modules = await (await boot()).modules();
    const byId = new Map(modules.map((m) => [m.id, m]));

    expect(byId.get("shop")?.browserSignIn).toBe(SITE);
    expect(byId.get("stray")).not.toHaveProperty("browserSignIn");
    expect(byId.get("typed")).not.toHaveProperty("browserSignIn");
    expect(byId.get("plain")).not.toHaveProperty("browserSignIn");
  });
});

describe("POST /api/modules/:id/browser-sign-in", () => {
  it("opens the connector's own site in the browser behind cdpUrl", async () => {
    const seen: string[] = [];
    const panel = await boot({ cdpUrl: "http://browser:9223", open: async (origin, cdp) => void seen.push(origin, cdp) });
    const response = await panel.openPage("shop");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(seen).toEqual([SITE, "http://browser:9223"]);
  });

  it("hands the connector's valid sign-in origins to the opener so it can recognize the moved tab", async () => {
    const seen: Array<readonly string[] | undefined> = [];
    const panel = await boot({ cdpUrl: "http://browser:9223", open: async (_origin, _cdp, signIn) => void seen.push(signIn) });
    await panel.openPage("shop");

    expect(seen).toEqual([["https://auth.shop.test", "https://sso.shop.test"]]);
  });

  it("answers not_supported, and opens nothing, when there is no browser service", async () => {
    const seen: string[] = [];
    const panel = await boot({ open: async (origin) => void seen.push(origin) });
    const response = await panel.openPage("shop");

    expect(response.status).toBe(501);
    expect(await response.json()).toEqual({ error: "not_supported" });
    expect(seen).toEqual([]);
  });

  it("answers browser_unreachable when the browser cannot be driven", async () => {
    const panel = await boot({
      cdpUrl: "http://browser:9223",
      open: async () => {
        throw new Error("connect ECONNREFUSED");
      },
    });
    const response = await panel.openPage("shop");

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "browser_unreachable" });
  });

  it("is 404 for an unknown module, and 400 for one that does not sign in through the browser", async () => {
    const panel = await boot({ cdpUrl: "http://browser:9223", open: async () => undefined });

    expect((await panel.openPage("nope")).status).toBe(404);
    for (const id of ["plain", "stray", "typed"]) {
      const response = await panel.openPage(id);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "no_browser_sign_in" });
    }
  });

  it("needs a signed-in session and the csrf header when the panel has a front door", async () => {
    const panel = await boot({ cdpUrl: "http://browser:9223", front: true, open: async () => undefined });
    const { "x-pontix-token": _token, ...withoutToken } = panel.headers;

    expect((await fetch(`${panel.base}/api/modules/shop/browser-sign-in`, { method: "POST", body: "{}" })).status).toBe(401);
    expect((await fetch(`${panel.base}/api/modules/shop/browser-sign-in`, { method: "POST", headers: withoutToken, body: "{}" })).status).toBe(403);
    expect((await panel.openPage("shop")).status).toBe(200);
  });
});
