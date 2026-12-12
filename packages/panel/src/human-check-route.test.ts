import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CheckOutcome, CheckRunner } from "./human-check.js";
import { createPanel } from "./server.js";

/** The human-check routes and the notice they clear, against a fake CLI and a fake browser worker. */

const PASSPHRASE = "a-long-enough-passphrase";
const ORIGIN = "https://www.shop.test";

let dir: string;
let closeServer: (() => Promise<void>) | undefined;

function fakeCli(): string {
  const base = { homepage: ORIGIN, sourceKind: "browser_automation", category: "other", credentials: [], tools: [] };
  const inspect = {
    modules: [
      { ...base, id: "shop", displayName: "Shop", browserOrigins: [ORIGIN], humanCheck: { url: `${ORIGIN}/challenge`, cookie: "cf_clearance" } },
      { ...base, id: "plain", displayName: "Plain" },
    ],
  };
  const path = join(dir, "fake-pontix");
  writeFileSync(path, `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify(inspect)}\nEOF\n`);
  chmodSync(path, 0o755);
  return path;
}

const writeEvents = (events: object[]): void =>
  writeFileSync(join(dir, "status.json"), JSON.stringify({ startedAt: 1, updatedAt: 2, modules: [], events }));
const call = (at: number, code?: string) => ({
  at,
  module: "shop",
  tool: "search",
  outcome: code === undefined ? "ok" : "error",
  durationMs: 1,
  ...(code === undefined ? {} : { code }),
});

async function boot(options: { cdpUrl?: string; run?: CheckRunner; open?: boolean } = {}) {
  const { server, listen } = createPanel({
    ...(options.open === false ? { passphrase: PASSPHRASE } : { openAccess: true }),
    configPath: join(dir, "panel.json"),
    sources: { cli: fakeCli(), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
    updates: null,
    port: 0,
    ...(options.cdpUrl === undefined ? {} : { cdpUrl: options.cdpUrl }),
    ...(options.run === undefined ? {} : { humanCheckRunner: options.run }),
  });
  const address = await listen();
  const base = `http://127.0.0.1:${address.port}`;
  closeServer = () => new Promise((done) => server.close(() => done()));
  let headers: Record<string, string> = { "content-type": "application/json" };
  if (options.open === false) {
    const response = await fetch(`${base}/api/login`, { method: "POST", headers, body: JSON.stringify({ passphrase: PASSPHRASE }) });
    const { token } = (await response.json()) as { token: string };
    headers = { ...headers, cookie: (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "", "x-pontix-token": token };
  }
  return {
    base,
    headers,
    modules: async () =>
      ((await (await fetch(`${base}/api/modules`, { headers })).json()) as { modules: { id: string; humanCheckNeeded?: boolean }[] }).modules,
    start: (id: string) => fetch(`${base}/api/modules/${id}/human-check`, { method: "POST", headers, body: "{}" }),
    status: async (sid: string) => (await fetch(`${base}/api/human-checks/${sid}`, { headers })).json() as Promise<CheckOutcome & { state: string }>,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-human-check-route-"));
});

afterEach(async () => {
  await closeServer?.();
  closeServer = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("the human-check notice in the module list", () => {
  it("is set when the latest call failed with human_check_required", async () => {
    writeEvents([call(20, "human_check_required"), call(10)]);
    const panel = await boot({ cdpUrl: "http://browser:9223" });

    expect((await panel.modules()).find((m) => m.id === "shop")?.humanCheckNeeded).toBe(true);
  });

  it("is not set after a later successful call, or for a connector with no check", async () => {
    writeEvents([call(30), call(20, "human_check_required")]);
    const panel = await boot({ cdpUrl: "http://browser:9223" });
    const modules = await panel.modules();

    expect(modules.find((m) => m.id === "shop")).not.toHaveProperty("humanCheckNeeded");
    expect(modules.find((m) => m.id === "plain")).not.toHaveProperty("humanCheckNeeded");
  });

  it("is cleared by a check the owner passed, until a newer call fails again", async () => {
    writeEvents([call(Date.now() - 60_000, "human_check_required")]);
    const panel = await boot({ cdpUrl: "http://browser:9223", run: async () => ({ state: "done" }) });
    const started = (await (await panel.start("shop")).json()) as { session: string };
    await expect.poll(async () => (await panel.status(started.session)).state).toBe("done");

    expect((await panel.modules()).find((m) => m.id === "shop")).not.toHaveProperty("humanCheckNeeded");

    writeEvents([call(Date.now() + 60_000, "human_check_required")]);
    expect((await panel.modules()).find((m) => m.id === "shop")?.humanCheckNeeded).toBe(true);
  });
});

describe("POST /api/modules/:id/human-check", () => {
  it("starts a check and answers with its session, then reports the outcome", async () => {
    let release!: (outcome: CheckOutcome) => void;
    const panel = await boot({ cdpUrl: "http://browser:9223", run: () => new Promise((done) => (release = done)) });
    const response = await panel.start("shop");
    const { session } = (await response.json()) as { session: string };

    expect(response.status).toBe(200);
    expect(session).toMatch(/^[0-9a-f]{32}$/);
    expect(await panel.status(session)).toEqual({ state: "running" });
    release({ state: "timeout" });
    await expect.poll(async () => (await panel.status(session)).state).toBe("timeout");
  });

  it("hands the runner the connector's own declaration and the browser address", async () => {
    const seen: unknown[] = [];
    const panel = await boot({
      cdpUrl: "http://browser:9223",
      run: async (spec, cdpUrl) => {
        seen.push(spec, cdpUrl);
        return { state: "done" };
      },
    });
    await panel.start("shop");

    await expect.poll(() => seen.length).toBe(2);
    expect(seen).toEqual([{ url: `${ORIGIN}/challenge`, cookie: "cf_clearance" }, "http://browser:9223"]);
  });

  it("is 404 for an unknown module and 400 for one with no human check", async () => {
    const panel = await boot({ cdpUrl: "http://browser:9223" });

    expect((await panel.start("nope")).status).toBe(404);
    const plain = await panel.start("plain");
    expect(plain.status).toBe(400);
    expect(await plain.json()).toEqual({ error: "no_human_check" });
  });

  it("answers not_supported when there is no browser service", async () => {
    const panel = await boot();
    const response = await panel.start("shop");

    expect(response.status).toBe(501);
    expect(await response.json()).toEqual({ error: "not_supported" });
  });

  it("is 409 while a check for the connector is already running", async () => {
    const panel = await boot({ cdpUrl: "http://browser:9223", run: () => new Promise(() => undefined) });
    expect((await panel.start("shop")).status).toBe(200);
    const second = await panel.start("shop");

    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: "check_in_progress" });
  });

  it("needs the panel's csrf header when the panel has a front door", async () => {
    const panel = await boot({ cdpUrl: "http://browser:9223", open: false, run: async () => ({ state: "done" }) });
    const { "x-pontix-token": _token, ...withoutToken } = panel.headers;

    expect((await fetch(`${panel.base}/api/modules/shop/human-check`, { method: "POST", headers: withoutToken, body: "{}" })).status).toBe(403);
    expect((await panel.start("shop")).status).toBe(200);
  });

  it("is refused without a signed-in session", async () => {
    const panel = await boot({ cdpUrl: "http://browser:9223", open: false });
    const response = await fetch(`${panel.base}/api/modules/shop/human-check`, { method: "POST", body: "{}" });

    expect(response.status).toBe(401);
  });
});

describe("GET /api/human-checks/:sid", () => {
  it("is 404 for a session that does not exist", async () => {
    const panel = await boot({ cdpUrl: "http://browser:9223" });

    expect((await fetch(`${panel.base}/api/human-checks/${"0".repeat(32)}`, { headers: panel.headers })).status).toBe(404);
  });
});
