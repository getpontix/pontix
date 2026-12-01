import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretStore } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPanel } from "./server.js";

/**
 * After a browser sign-in stores a credential, the panel confirms the
 * connector's field names on its own, with no further click.
 */

const TOKEN_URL = "https://oauth.shop.example.test/token";
const realFetch = globalThis.fetch;

let dir: string;
let base: string;
let idle: () => Promise<void>;
let close: () => Promise<void>;

const module = (id: string, extra: Record<string, unknown>) => ({
  id,
  displayName: id,
  homepage: "https://shop.example.test",
  sourceKind: "private_api",
  category: "other",
  credentials: [],
  tools: [],
  ...extra,
});

function fakeCli(): string {
  const inspect = {
    modules: [
      module("chat", { interactiveLogin: true }),
      module("chatfail", { interactiveLogin: true }),
      module("shop", {
        credentials: [
          { name: "clientId", env: "PONTIX_SHOP_CLIENT_ID", required: true, secret: false, description: "" },
          { name: "refreshToken", env: "PONTIX_SHOP_REFRESH_TOKEN", required: true, secret: true, description: "" },
        ],
        oauth: {
          authorizationUrl: "https://oauth.shop.example.test/auth",
          tokenUrl: TOKEN_URL,
          scopes: ["read"],
          clientIdField: "clientId",
          refreshTokenField: "refreshToken",
        },
      }),
    ],
  };
  const report = { module: "x", login: { ok: true }, tools: [{ name: "x_list", ok: true }], fields: [] };
  const path = join(dir, "fake-pontix");
  writeFileSync(
    path,
    `#!/bin/sh
case "$1" in
  inspect) cat <<'JSON'
${JSON.stringify(inspect)}
JSON
  ;;
  login)
    if [ "$2" = "chatfail" ]; then echo '{"type":"done","ok":false,"message":"Declined."}'; exit 1; fi
    echo '{"type":"done","ok":true,"message":"Connected."}'
  ;;
  capture) echo "$2" >> "${join(dir, "captures.log")}"
    cat <<'JSON'
${JSON.stringify(report)}
JSON
  ;;
esac
`,
    { mode: 0o755 },
  );
  chmodSync(path, 0o755);
  return path;
}

const captures = (): string[] =>
  existsSync(join(dir, "captures.log")) ? readFileSync(join(dir, "captures.log"), "utf8").split("\n").filter(Boolean) : [];

async function until(check: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("timed out waiting");
}

const confirmationOf = async (id: string): Promise<{ ok: boolean } | undefined> =>
  (
    (await (await realFetch(`${base}/api/modules`)).json()) as {
      modules: { id: string; confirmation?: { ok: boolean } }[];
    }
  ).modules.find((candidate) => candidate.id === id)?.confirmation;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pontix-confirm-sign-in-"));
  writeFileSync(join(dir, "pontix.env"), "");
  vi.stubGlobal("fetch", (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    String(input) === TOKEN_URL
      ? Promise.resolve(new Response(JSON.stringify({ access_token: "a", refresh_token: "r" })))
      : realFetch(input, init),
  );
  const store = SecretStore.open(join(dir, "secrets.json"), "0123456789abcdef0123456789abcdef");
  store.set("shop", "clientId", "client-id");
  const panel = createPanel({
    openAccess: true,
    configPath: join(dir, "panel.json"),
    secrets: store,
    sources: {
      cli: fakeCli(),
      envFile: join(dir, "pontix.env"),
      statusFile: join(dir, "status.json"),
      iconDir: join(dir, "icons"),
      confirmationsFile: join(dir, "confirmations.json"),
    },
    updates: null,
    port: 0,
  });
  const address = await panel.listen();
  base = `http://127.0.0.1:${address.port}`;
  idle = panel.confirmationsIdle;
  close = () => new Promise((done) => panel.server.close(() => done()));
});

afterEach(async () => {
  await idle();
  await close();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

describe("confirming after a sign-in", () => {
  it("starts when the browser sign-in comes back with a token", async () => {
    const started = await realFetch(`${base}/api/modules/shop/oauth/start`, { method: "POST" });
    const state = new URL(((await started.json()) as { url: string }).url).searchParams.get("state") ?? "";

    const answered = await realFetch(`${base}/oauth/callback?${new URLSearchParams({ code: "c", state })}`);
    expect(answered.status).toBe(200);

    await until(async () => (await confirmationOf("shop")) !== undefined);
    expect((await confirmationOf("shop"))?.ok).toBe(true);
    expect(captures()).toEqual(["shop"]);
  });

  it("does not start when the provider refused the sign-in", async () => {
    const started = await realFetch(`${base}/api/modules/shop/oauth/start`, { method: "POST" });
    const state = new URL(((await started.json()) as { url: string }).url).searchParams.get("state") ?? "";

    const answered = await realFetch(`${base}/oauth/callback?${new URLSearchParams({ error: "access_denied", state })}`);
    await idle();

    expect(answered.status).toBe(400);
    expect(captures()).toEqual([]);
  });

  it("starts when an interactive login finishes with a stored credential", async () => {
    const session = ((await (await realFetch(`${base}/api/modules/chat/interactive-login`, { method: "POST", body: "{}" })).json()) as {
      session: string;
    }).session;

    await until(async () => (await confirmationOf("chat")) !== undefined);
    expect(captures()).toEqual(["chat"]);
    expect(session).toMatch(/^[0-9a-f]{32}$/);
  });

  it("does not start when an interactive login fails", async () => {
    const session = ((await (await realFetch(`${base}/api/modules/chatfail/interactive-login`, { method: "POST", body: "{}" })).json()) as {
      session: string;
    }).session;

    await until(
      async () =>
        (
          (await (await realFetch(`${base}/api/login-sessions/${session}/events?after=0`)).json()) as { done: boolean }
        ).done,
    );
    await idle();

    expect(captures()).toEqual([]);
  });
});
