import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LayerRefusal, type RefusalCode } from "./module-layer.js";
import { createPanel } from "./server.js";
import { UpdateChecker } from "./updates.js";

/**
 * The container's in-place update and rollback routes, against a fake layer:
 * nothing here downloads, verifies or writes a package.
 */

const PASSPHRASE = "a-long-enough-passphrase";
let dir: string;
let stop: () => Promise<void>;

function module(id: string, version: string, install: "npm" | "checkout" | "layer", extra: object = {}) {
  return {
    id,
    package: `@pontix/adapter-${id}`,
    version,
    install,
    ...(install === "npm" ? { installRoot: join(dir, "app") } : {}),
    ...extra,
    displayName: id,
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: [],
    tools: [],
  };
}

function fakeLayer() {
  return {
    install: vi.fn(async (request: { id: string; version: string }) => ({
      id: request.id,
      version: request.version,
      previous: null,
      path: "/data/modules/x",
    })),
    rollback: vi.fn(async (_id: string) => ({ removed: "0.5.0" as string | null })),
  };
}

async function start(modules: unknown[], options: { layer?: ReturnType<typeof fakeLayer> | null; container?: boolean; latest?: string } = {}) {
  const inspectFile = join(dir, "inspect.json");
  writeFileSync(inspectFile, JSON.stringify({ modules }));
  mkdirSync(join(dir, "app", "node_modules"), { recursive: true });
  const cli = join(dir, "pontix");
  writeFileSync(cli, `#!/bin/sh\ncat "${inspectFile}"\n`, { mode: 0o755 });
  const runner = vi.fn(async () => ({ stdout: "", stderr: "" }));
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ "dist-tags": { latest: options.latest ?? "0.6.0" } })));
  const layer = options.layer === undefined ? fakeLayer() : options.layer;
  const { server, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: join(dir, "panel.json"),
    sources: { cli, envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
    port: 0,
    updates: new UpdateChecker({ fetch: fetcher as never }),
    container: options.container ?? true,
    runner: runner as never,
    moduleLayer: layer,
  });
  const address = await listen();
  const url = `http://127.0.0.1:${address.port}`;
  stop = () => new Promise<void>((done) => server.close(() => done()));
  const login = await fetch(`${url}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASSPHRASE }),
  });
  const token = ((await login.json()) as { token: string }).token;
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const authed = { cookie, "x-pontix-token": token };
  return {
    layer,
    runner,
    cookie,
    updates: async () => (await fetch(`${url}/api/updates`, { headers: { cookie } })).json() as Promise<Record<string, any>>,
    post: (path: string, headers: Record<string, string> = authed, body?: unknown) =>
      fetch(`${url}${path}`, {
        method: "POST",
        headers: body === undefined ? headers : { ...headers, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-layer-route-"));
});

afterEach(async () => {
  await stop?.();
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/updates with the module layer on", () => {
  it("marks an available update installable in place, and says the panel updates in place", async () => {
    const panel = await start([module("alpha", "0.4.0", "npm"), module("beta", "0.6.0", "layer", { imageVersion: "0.4.0" })]);
    const answer = await panel.updates();

    expect(answer["container"]).toBe(true);
    expect(answer["moduleUpdates"]).toBe(true);
    expect(answer["updates"]["alpha"]).toMatchObject({ latest: "0.6.0", updateAvailable: true, layer: true });
    expect(answer["updates"]["alpha"]).not.toHaveProperty("command");
    // The running (layer) version is what is compared: 0.6.0 is current.
    expect(answer["updates"]["beta"]).toMatchObject({ updateAvailable: false });
    expect(answer["updates"]["beta"]).not.toHaveProperty("layer");
  });

  it("compares the layer's running version, so a layer behind latest is installable", async () => {
    const panel = await start([module("beta", "0.5.0", "layer", { imageVersion: "0.4.0" })]);
    expect((await panel.updates())["updates"]["beta"]).toMatchObject({ updateAvailable: true, layer: true });
  });

  it("does not mark a module the route would refuse, and the route refuses it the same way", async () => {
    const panel = await start([module("alpha", "0.4.0", "npm", { package: "left-pad" })]);
    expect((await panel.updates())["updates"]["alpha"]?.layer).toBeUndefined();
    const response = await panel.post("/api/modules/alpha/update");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "not_layer_installable" });
  });

  it("offers a baked checkout, as the image lays adapters out, and nothing when the layer is off", async () => {
    const checkout = await start([module("alpha", "0.4.0", "checkout")]);
    expect((await checkout.updates())["updates"]["alpha"]).toMatchObject({ updateAvailable: true, layer: true });
    await stop();

    const off = await start([module("alpha", "0.4.0", "npm")], { layer: null });
    const answer = await off.updates();
    expect(answer["moduleUpdates"]).toBe(false);
    expect(answer["updates"]["alpha"]).not.toHaveProperty("layer");
  });
});

describe("POST /api/modules/:id/update in a container with the module layer", () => {
  it("installs the registry's latest, ignoring whatever the request says, and answers live", async () => {
    const panel = await start([module("alpha", "0.4.0", "npm")]);
    const response = await panel.post("/api/modules/alpha/update", undefined, { version: "9.9.9", package: "evil" });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, id: "alpha", version: "0.6.0", live: true });
    expect(panel.layer?.install).toHaveBeenCalledExactlyOnceWith({ id: "alpha", version: "0.6.0" });
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("does not install when the running version is already the latest", async () => {
    const panel = await start([module("alpha", "0.6.0", "layer")]);
    const response = await panel.post("/api/modules/alpha/update");

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "no_update" });
    expect(panel.layer?.install).not.toHaveBeenCalled();
  });

  it("logs an unexpected layer failure with the route and module, never the body", async () => {
    const layer = fakeLayer();
    layer.install.mockRejectedValueOnce(new TypeError("boom"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const panel = await start([module("alpha", "0.4.0", "npm")], { layer });
    const response = await panel.post("/api/modules/alpha/update", undefined, { secret: "hunter2" });
    const logged = spy.mock.calls.map((call) => String(call[0])).join("\n");
    spy.mockRestore();

    expect(response.status).toBe(500);
    expect(logged).toContain("update to 0.6.0 alpha: unexpected failure: TypeError: boom");
    expect(logged).not.toContain("hunter2");
  });

  it("installs over a baked checkout, which is how the image lays adapters out", async () => {
    const panel = await start([module("alpha", "0.4.0", "checkout")]);
    const response = await panel.post("/api/modules/alpha/update");

    expect(response.status).toBe(200);
    expect(panel.layer?.install).toHaveBeenCalledExactlyOnceWith({ id: "alpha", version: "0.6.0" });
  });

  it.each([
    ["identity_mismatch", 422],
    ["no_provenance", 422],
    ["integrity_mismatch", 422],
    ["core_incompatible", 422],
    ["dependency_changed", 422],
    ["verifier_unavailable", 422],
    ["not_newer", 409],
    ["network", 502],
    ["io", 500],
  ] as [RefusalCode, number][])("maps the refusal %s to %i with its code", async (code, status) => {
    const layer = fakeLayer();
    layer.install.mockRejectedValue(new LayerRefusal(code, `because ${code}`));
    const panel = await start([module("alpha", "0.4.0", "npm")], { layer });
    const response = await panel.post("/api/modules/alpha/update");

    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ ok: false, error: code, message: `because ${code}` });
  });

  it("answers 500 without describing an unexpected failure", async () => {
    const layer = fakeLayer();
    layer.install.mockRejectedValue(new Error("secret path /data/x"));
    const panel = await start([module("alpha", "0.4.0", "npm")], { layer });
    const response = await panel.post("/api/modules/alpha/update");

    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("secret");
  });

  it("keeps the container refusal when module updates are off", async () => {
    const panel = await start([module("alpha", "0.4.0", "npm")], { layer: null });
    const response = await panel.post("/api/modules/alpha/update");

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "container" });
  });

  it("is not used outside a container, where the package manager updates", async () => {
    const panel = await start([module("alpha", "0.4.0", "npm")], { container: false });
    await panel.post("/api/modules/alpha/update");

    expect(panel.layer?.install).not.toHaveBeenCalled();
    expect(panel.runner).toHaveBeenCalled();
  });
});

describe("POST /api/modules/:id/rollback", () => {
  it("needs a session and the CSRF header", async () => {
    const panel = await start([module("alpha", "0.5.0", "layer")]);

    expect((await panel.post("/api/modules/alpha/rollback", {})).status).toBe(401);
    expect((await panel.post("/api/modules/alpha/rollback", { cookie: panel.cookie })).status).toBe(403);
    expect(panel.layer?.rollback).not.toHaveBeenCalled();
  });

  it("answers 404 for an unknown module", async () => {
    const panel = await start([module("alpha", "0.5.0", "layer")]);
    expect((await panel.post("/api/modules/ghost/rollback")).status).toBe(404);
    expect(panel.layer?.rollback).not.toHaveBeenCalled();
  });

  it("answers 409 for a module that runs the image's own version", async () => {
    const panel = await start([module("alpha", "0.5.0", "npm")]);
    const response = await panel.post("/api/modules/alpha/rollback");

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "not_layer" });
    expect(panel.layer?.rollback).not.toHaveBeenCalled();
  });

  it("answers 409 when module updates are off", async () => {
    const panel = await start([module("alpha", "0.5.0", "layer")], { layer: null });
    const response = await panel.post("/api/modules/alpha/rollback");

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "module_updates_off" });
  });

  it("rolls the layer module back and answers live with the refreshed modules", async () => {
    const panel = await start([module("alpha", "0.5.0", "layer", { imageVersion: "0.4.0" })]);
    const response = await panel.post("/api/modules/alpha/rollback");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, live: true, modules: [{ id: "alpha" }] });
    expect(panel.layer?.rollback).toHaveBeenCalledExactlyOnceWith("alpha");
  });

  it("maps a layer refusal like the update does", async () => {
    const layer = fakeLayer();
    layer.rollback.mockRejectedValue(new LayerRefusal("io", "cannot write"));
    const panel = await start([module("alpha", "0.5.0", "layer")], { layer });
    const response = await panel.post("/api/modules/alpha/rollback");

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: "io", message: "cannot write" });
  });
});
