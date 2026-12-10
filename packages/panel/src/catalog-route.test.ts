import type { VersionChoice } from "./compatible-version.js";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LayerRefusal } from "./module-layer.js";
import { createPanel } from "./server.js";
import type { CommandRunner } from "./updater.js";
import { UpdateChecker } from "./updates.js";

/**
 * `GET /api/catalog` and `POST /api/catalog/:id/install`. The registry and the
 * runner are stubs: no test here touches a network or runs a package manager.
 */

const PASSPHRASE = "a-long-enough-passphrase";
let dir: string;
let inspectFile: string;
let stop: () => Promise<void>;

interface Cli {
  install: "npm" | "checkout";
  installRoot?: string;
}

function writeInspect(cli: Cli | undefined, installed: string[] = []): void {
  const modules = installed.map((id) => ({
    id,
    package: `@pontix/adapter-${id}`,
    version: "1.0.0",
    install: "npm",
    displayName: id,
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: [],
    tools: [],
  }));
  writeFileSync(inspectFile, JSON.stringify({ modules, ...(cli === undefined ? {} : { cli }) }));
}

function root(name: string, files: string[] = []): string {
  const path = join(dir, name);
  mkdirSync(join(path, "node_modules"), { recursive: true });
  for (const file of files) writeFileSync(join(path, file), "");
  return path;
}

/** A module layer that installs nothing: only what the route asked of it is recorded. */
function fakeLayer() {
  return {
    install: vi.fn(async (request: { id: string; version: string }) => ({
      id: request.id,
      version: request.version,
      previous: null,
      path: "/data/modules/x",
    })),
    rollback: vi.fn(async (_id: string) => ({ removed: null as string | null })),
    uninstall: vi.fn(async (_id: string) => ({ removed: "1.2.3" })),
  };
}

/** The registry: a search listing the given ids, each manifest at 1.2.3. */
function registry(ids: string[], others: string[] = []) {
  return vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url.includes("/-/v1/search")) {
      return new Response(JSON.stringify({ objects: [...ids.map((id) => `@pontix/adapter-${id}`), ...others].map((name) => ({ package: { name } })) }));
    }
    const name = decodeURIComponent(url.split("/").slice(-2, -1)[0] ?? "");
    return new Response(JSON.stringify({ name, version: "1.2.3", description: `${name} connector` }));
  });
}

interface Started {
  url: string;
  runner: ReturnType<typeof vi.fn>;
  signedIn: { cookie: string; token: string };
  catalog: () => Promise<{ connectors: Record<string, any>[]; registry: string; container: boolean }>;
  install: (id: string, headers?: Record<string, string>) => Promise<Response>;
}

async function start(
  options: {
    fetch?: unknown;
    container?: boolean;
    layer?: ReturnType<typeof fakeLayer>;
    /** `null` is PONTIX_PANEL_UPDATE_CHECK=off. */
    updates?: null;
    compatibleVersion?: (id: string) => Promise<VersionChoice>;
    run?: (file: string, args: readonly string[]) => Promise<{ stdout: string; stderr: string }>;
  } = {},
): Promise<Started> {
  const runner = vi.fn(options.run ?? (async () => ({ stdout: "", stderr: "" })));
  const cli = join(dir, "pontix");
  writeFileSync(cli, `#!/bin/sh\ncat "${inspectFile}"\n`, { mode: 0o755 });
  const catalogPath = join(dir, "catalog.json");
  writeFileSync(
    catalogPath,
    JSON.stringify({
      connectors: [
        { id: "bundled", name: "Bundled", category: "other", status: "installable", package: "@pontix/adapter-bundled", brand: { bg: "#000" } },
        { id: "soon", name: "Soon", category: "other", status: "planned" },
      ],
    }),
  );
  const { server, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: join(dir, "panel.json"),
    catalogPath,
    sources: { cli, envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
    port: 0,
    updates: options.updates === null ? null : new UpdateChecker({ fetch: (options.fetch ?? registry([])) as never }),
    container: options.container ?? false,
    runner: runner as unknown as CommandRunner,
    ...(options.layer === undefined ? {} : { moduleLayer: options.layer }),
    ...(options.compatibleVersion === undefined ? {} : { compatibleVersion: options.compatibleVersion }),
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
  return {
    url,
    runner,
    signedIn: { cookie, token },
    catalog: async () => (await fetch(`${url}/api/catalog`, { headers: { cookie } })).json() as never,
    install: (id, headers = { cookie, "x-pontix-token": token }) =>
      fetch(`${url}/api/catalog/${id}/install`, { method: "POST", headers }),
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-catalog-"));
  inspectFile = join(dir, "inspect.json");
});

afterEach(async () => {
  await stop?.();
  rmSync(dir, { recursive: true, force: true });
});

const offline = () =>
  vi.fn(async () => {
    throw new TypeError("fetch failed");
  });

describe("GET /api/catalog", () => {
  it("answers the bundled catalogue and says so when the registry is unreachable", async () => {
    writeInspect({ install: "npm", installRoot: root("app", ["pnpm-lock.yaml"]) });
    const panel = await start({ fetch: offline() });

    const answer = await panel.catalog();
    expect(answer.registry).toBe("offline");
    expect(answer.connectors.map((entry) => entry.id)).toEqual(["bundled", "soon"]);
    // Nothing vouches for a version, so the panel offers a command, not a button.
    expect(answer.connectors[0]?.install).toMatchObject({ kind: "manual", reason: "registry_unavailable" });
    expect(answer.connectors[1]).not.toHaveProperty("install");
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("lists a published connector that is not in catalog.json, with the command a click would run", async () => {
    const app = root("app", ["pnpm-lock.yaml"]);
    writeInspect({ install: "npm", installRoot: app }, ["owned"]);
    const panel = await start({ fetch: registry(["fresh", "owned"]) });

    const answer = await panel.catalog();
    expect(answer.registry).toBe("live");
    const fresh = answer.connectors.find((entry) => entry.id === "fresh");
    expect(fresh).toMatchObject({
      status: "installable",
      package: "@pontix/adapter-fresh",
      version: "1.2.3",
      installed: false,
      install: { kind: "button", command: "pnpm add @pontix/adapter-fresh@1.2.3" },
    });
    const owned = answer.connectors.find((entry) => entry.id === "owned");
    expect(owned?.installed).toBe(true);
    expect(owned).not.toHaveProperty("install");
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("says module updates are off inside a container without the layer, and offers no command", async () => {
    writeInspect({ install: "npm", installRoot: root("app") });
    const panel = await start({ fetch: registry(["fresh"]), container: true });

    const answer = await panel.catalog();
    expect(answer.container).toBe(true);
    const install = answer.connectors.find((entry) => entry.id === "fresh")?.install;
    expect(install).toMatchObject({ kind: "manual", reason: "module_updates_off" });
    expect(install).not.toHaveProperty("command");
  });

  it("refuses to run anything from a checkout, and says what to type", async () => {
    writeInspect({ install: "checkout" });
    const panel = await start({ fetch: registry(["fresh"]) });

    const fresh = (await panel.catalog()).connectors.find((entry) => entry.id === "fresh");
    expect(fresh?.install).toMatchObject({
      kind: "manual",
      reason: "not_npm_install",
      command: "pnpm add @pontix/adapter-fresh@1.2.3",
    });
  });

  it("still answers when inspect fails, with no install button and nothing marked installed", async () => {
    writeInspect(undefined);
    const panel = await start({ fetch: registry(["fresh"]) });
    writeFileSync(inspectFile, "this is not json");

    const response = await fetch(`${panel.url}/api/catalog`, { headers: { cookie: panel.signedIn.cookie } });
    expect(response.status).toBe(200);
    const answer = (await response.json()) as { connectors: Record<string, any>[] };
    const fresh = answer.connectors.find((entry) => entry.id === "fresh");
    expect(fresh).toMatchObject({ installed: false, install: { kind: "manual", reason: "inspect_unavailable" } });
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("asks about the install root once per page, not once per entry", async () => {
    writeInspect({ install: "npm", installRoot: root("bare", ["package.json"]) });
    const panel = await start({
      fetch: registry(["a", "b", "c"]),
      run: async () => {
        throw new Error("npm is not here");
      },
    });

    const answer = await panel.catalog();
    expect(answer.connectors.filter((entry) => entry.install?.kind === "button")).toHaveLength(3);
    expect(panel.runner.mock.calls.filter((call) => call[1][0] === "prefix")).toHaveLength(1);
  });

  it("shows the same command the refusal message names for an unknown CLI install", async () => {
    writeInspect(undefined);
    const panel = await start({ fetch: registry(["fresh"]) });

    const fresh = (await panel.catalog()).connectors.find((entry) => entry.id === "fresh");
    expect(fresh?.install).toMatchObject({ kind: "manual", reason: "not_npm_install", command: "npm install @pontix/adapter-fresh@1.2.3" });
    expect(fresh?.install.message).toContain(fresh?.install.command);
  });

  it("needs a session", async () => {
    writeInspect(undefined);
    const panel = await start();
    expect((await fetch(`${panel.url}/api/catalog`)).status).toBe(401);
  });
});

describe("POST /api/catalog/:id/install", () => {
  it("refuses without a session and without the CSRF header", async () => {
    writeInspect({ install: "npm", installRoot: root("app", ["pnpm-lock.yaml"]) });
    const panel = await start({ fetch: registry(["fresh"]) });

    expect((await panel.install("fresh", {})).status).toBe(401);
    expect((await panel.install("fresh", { cookie: panel.signedIn.cookie })).status).toBe(403);
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("answers 404 for an id that is not in the official list, and never runs a command", async () => {
    writeInspect({ install: "npm", installRoot: root("app", ["pnpm-lock.yaml"]) });
    // `cli` and `core` live under the scope but are not connectors; `bundled` is
    // in catalog.json and not published, so the registry cannot vouch for it.
    const panel = await start({ fetch: registry(["fresh"], ["@pontix/cli", "@pontix/core"]) });

    for (const id of ["ghost", "cli", "core", "bundled", "..%2Fetc", "UPPER"]) {
      expect((await panel.install(id)).status, id).toBe(404);
    }
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("answers 503 when the registry cannot be asked", async () => {
    writeInspect({ install: "npm", installRoot: root("app", ["pnpm-lock.yaml"]) });
    const panel = await start({ fetch: offline() });

    const response = await panel.install("fresh");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "registry_unavailable" });
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("refuses a connector that is already installed", async () => {
    writeInspect({ install: "npm", installRoot: root("app", ["pnpm-lock.yaml"]) }, ["fresh"]);
    const panel = await start({ fetch: registry(["fresh"]) });

    const response = await panel.install("fresh");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "already_installed" });
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("refuses inside a container without running anything", async () => {
    writeInspect({ install: "npm", installRoot: root("app", ["pnpm-lock.yaml"]) });
    const panel = await start({ fetch: registry(["fresh"]), container: true });

    const response = await panel.install("fresh");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "container" });
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("refuses a checkout and an unknown CLI install", async () => {
    writeInspect({ install: "checkout" });
    const panel = await start({ fetch: registry(["fresh"]) });
    const response = await panel.install("fresh");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "not_npm_install" });

    writeInspect(undefined);
    expect(await (await panel.install("fresh")).json()).toMatchObject({ error: "not_npm_install" });
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("refuses yarn projects and says what to run instead", async () => {
    writeInspect({ install: "npm", installRoot: root("app", ["yarn.lock"]) });
    const panel = await start({ fetch: registry(["fresh"]) });

    const response = await panel.install("fresh");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: "yarn_unsupported",
      message: "Install with yarn: yarn add @pontix/adapter-fresh@1.2.3",
    });
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("runs pnpm add beside the CLI, with the registry's version", async () => {
    const app = root("app", ["pnpm-lock.yaml"]);
    writeInspect({ install: "npm", installRoot: app });
    const panel = await start({ fetch: registry(["fresh"]) });

    const response = await panel.install("fresh");
    expect(response.status).toBe(200);
    expect(panel.runner).toHaveBeenCalledTimes(1);
    expect(panel.runner).toHaveBeenCalledWith("pnpm", ["add", "@pontix/adapter-fresh@1.2.3"], {
      cwd: app,
      timeout: 180_000,
    });
  });

  it("runs a global npm install when the CLI lives in the global prefix", async () => {
    const prefix = join(dir, "g");
    mkdirSync(join(prefix, "lib", "node_modules"), { recursive: true });
    writeInspect({ install: "npm", installRoot: join(prefix, "lib") });
    const panel = await start({
      fetch: registry(["fresh"]),
      run: async (_file, args) => ({ stdout: args[0] === "prefix" ? prefix : "", stderr: "" }),
    });

    expect((await panel.install("fresh")).status).toBe(200);
    const installs = panel.runner.mock.calls.filter((call) => call[1][0] === "install");
    expect(installs).toEqual([
      ["npm", ["install", "--global", "--no-audit", "--no-fund", "@pontix/adapter-fresh@1.2.3"], { timeout: 180_000 }],
    ]);
  });

  it("allows one install per connector at a time", async () => {
    writeInspect({ install: "npm", installRoot: root("app", ["pnpm-lock.yaml"]) });
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => {
      release = done;
    });
    const panel = await start({
      fetch: registry(["fresh"]),
      run: async () => {
        await held;
        return { stdout: "", stderr: "" };
      },
    });

    const first = panel.install("fresh");
    await vi.waitFor(() => expect(panel.runner).toHaveBeenCalledTimes(1));
    const second = await panel.install("fresh");
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ error: "install_in_progress" });

    release();
    expect((await first).status).toBe(200);
    expect(panel.runner).toHaveBeenCalledTimes(1);
  });

  it("serializes installs of different connectors in the same root", async () => {
    writeInspect({ install: "npm", installRoot: root("app", ["pnpm-lock.yaml"]) });
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => {
      release = done;
    });
    const panel = await start({
      fetch: registry(["fresh", "other"]),
      run: async () => {
        await held;
        return { stdout: "", stderr: "" };
      },
    });

    const first = panel.install("fresh");
    await vi.waitFor(() => expect(panel.runner).toHaveBeenCalledTimes(1));
    const second = await panel.install("other");
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ error: "install_in_progress" });
    release();
    expect((await first).status).toBe(200);
    expect(panel.runner).toHaveBeenCalledTimes(1);
  });

  it("answers 200 and flags the modules as stale when the refresh after a good install fails", async () => {
    const app = root("app", ["pnpm-lock.yaml"]);
    writeInspect({ install: "npm", installRoot: app });
    const panel = await start({
      fetch: registry(["fresh"]),
      run: async () => {
        writeFileSync(inspectFile, "this is not json");
        return { stdout: "", stderr: "" };
      },
    });

    const response = await panel.install("fresh");
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, id: "fresh", version: "1.2.3", restartRequired: true, modulesStale: true });
    expect(body).not.toHaveProperty("modules");
  });

  it("refuses a CLI report whose root is relative, so nothing runs", async () => {
    writeInspect({ install: "npm", installRoot: "relative/app" });
    const panel = await start({ fetch: registry(["fresh"]) });

    const response = await panel.install("fresh");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "not_npm_install" });
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("answers 502 with the tail of stderr when the install fails", async () => {
    writeInspect({ install: "npm", installRoot: root("app", ["pnpm-lock.yaml"]) });
    const stderr = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n");
    const panel = await start({
      fetch: registry(["fresh"]),
      run: async () => {
        throw Object.assign(new Error("Command failed: pnpm add"), { stdout: "", stderr });
      },
    });

    const response = await panel.install("fresh");
    expect(response.status).toBe(502);
    const body = (await response.json()) as { error: string; output: string };
    expect(body.error).toBe("install_failed");
    expect(body.output.split("\n")).toHaveLength(20);
    expect(body.output.endsWith("line 40")).toBe(true);
  });

  it("on success answers the version and the refreshed modules, and flags the restart", async () => {
    const app = root("app", ["pnpm-lock.yaml"]);
    writeInspect({ install: "npm", installRoot: app });
    const panel = await start({
      fetch: registry(["fresh"]),
      run: async () => {
        writeInspect({ install: "npm", installRoot: app }, ["fresh"]);
        return { stdout: "", stderr: "" };
      },
    });

    const response = await panel.install("fresh");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { modules: { id: string }[] };
    expect(body).toMatchObject({ ok: true, id: "fresh", version: "1.2.3", restartRequired: true });
    expect(body.modules.map((module) => module.id)).toEqual(["fresh"]);
  });
});

/**
 * In a container with module updates on, a connector the image lacks is
 * installed into the module layer, never by a package manager.
 */
describe("in a container with the module layer on", () => {
  /** One layer-only module, as `pontix inspect` describes it after an install. */
  function writeLayerOnly(id: string): void {
    writeFileSync(
      inspectFile,
      JSON.stringify({
        modules: [
          {
            id,
            package: `@pontix/adapter-${id}`,
            version: "1.2.3",
            install: "layer",
            layerOnly: true,
            displayName: id,
            homepage: "https://example.test",
            sourceKind: "private_api",
            category: "other",
            credentials: [],
            tools: [],
          },
        ],
        cli: { install: "npm", installRoot: root("app") },
      }),
    );
  }

  it("answers an install descriptor for the layer instead of the next-image message", async () => {
    writeInspect({ install: "npm", installRoot: root("app") });
    const panel = await start({ fetch: registry(["fresh"]), container: true, layer: fakeLayer() });

    const answer = await panel.catalog();

    expect(answer.container).toBe(true);
    expect(answer.connectors.find((entry) => entry.id === "fresh")?.install).toEqual({
      kind: "layer",
      package: "@pontix/adapter-fresh",
      version: "1.2.3",
    });
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("says the registry is unreachable when it cannot vouch for a version", async () => {
    writeInspect({ install: "npm", installRoot: root("app") });
    const panel = await start({ fetch: offline(), container: true, layer: fakeLayer() });

    // The bundled entry has no live version, so there is nothing the layer could install.
    expect((await panel.catalog()).connectors.find((entry) => entry.id === "bundled")?.install).toMatchObject({
      kind: "manual",
      reason: "registry_unavailable",
    });
  });

  it("says registry requests are off, not unreachable, when the update check is switched off", async () => {
    writeInspect({ install: "npm", installRoot: root("app") });
    const panel = await start({ updates: null, container: true, layer: fakeLayer() });

    const install = (await panel.catalog()).connectors.find((entry) => entry.id === "bundled")?.install;
    expect(install).toMatchObject({ kind: "manual", reason: "registry_off" });
    expect(install).toMatchObject({ message: expect.stringContaining("PONTIX_PANEL_UPDATE_CHECK=off") });
  });

  it("offers nothing for a connector that is installed, whether the image or the layer has it", async () => {
    writeLayerOnly("fresh");
    const panel = await start({ fetch: registry(["fresh"]), container: true, layer: fakeLayer() });

    const fresh = (await panel.catalog()).connectors.find((entry) => entry.id === "fresh");
    expect(fresh?.installed).toBe(true);
    expect(fresh).not.toHaveProperty("install");
  });

  it("installs the registry's version into the layer, runs no command, and answers live", async () => {
    writeInspect({ install: "npm", installRoot: root("app") });
    const layer = fakeLayer();
    const panel = await start({ fetch: registry(["fresh"]), container: true, layer });

    const response = await panel.install("fresh");

    expect(response.status).toBe(200);
    // Only the id came from the request: the version is the registry's own.
    expect(layer.install).toHaveBeenCalledExactlyOnceWith({ id: "fresh", version: "1.2.3" });
    expect(await response.json()).toMatchObject({ ok: true, id: "fresh", version: "1.2.3", live: true });
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("shows the connector as installed once the layer holds it, ready to be enabled", async () => {
    writeInspect({ install: "npm", installRoot: root("app") });
    const layer = fakeLayer();
    layer.install.mockImplementation(async (request) => {
      writeLayerOnly(request.id);
      return { id: request.id, version: request.version, previous: null, path: "/data/modules/x" };
    });
    const panel = await start({ fetch: registry(["fresh"]), container: true, layer });

    const body = (await (await panel.install("fresh")).json()) as { modules: { id: string; install: string; layerOnly?: true; enabled: boolean }[] };

    expect(body.modules).toMatchObject([{ id: "fresh", install: "layer", layerOnly: true, enabled: false }]);
    const switched = await fetch(`${panel.url}/api/modules/fresh/enabled`, {
      method: "POST",
      headers: { cookie: panel.signedIn.cookie, "x-pontix-token": panel.signedIn.token, "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect(switched.status).toBe(200);
    expect(((await switched.json()) as { modules: { id: string; enabled: boolean }[] }).modules).toMatchObject([{ id: "fresh", enabled: true }]);
  });

  it("offers Install again once the connector is uninstalled, with the descriptor worked out now", async () => {
    writeLayerOnly("fresh");
    const panel = await start({ fetch: registry(["fresh"]), container: true, layer: fakeLayer() });
    expect((await panel.catalog()).connectors.find((entry) => entry.id === "fresh")).not.toHaveProperty("install");

    // What `pontix inspect` says once the layer no longer holds it.
    writeInspect({ install: "npm", installRoot: root("app") });

    const fresh = (await panel.catalog()).connectors.find((entry) => entry.id === "fresh");
    expect(fresh).toMatchObject({ installed: false, install: { kind: "layer", package: "@pontix/adapter-fresh", version: "1.2.3" } });
  });

  it("installs the core-compatible version, not the registry's latest", async () => {
    writeInspect({ install: "npm", installRoot: root("app") });
    const layer = fakeLayer();
    const panel = await start({ fetch: registry(["fresh"]), container: true, layer, compatibleVersion: async () => ({ ok: true, version: "1.1.0" }) });

    // The row advertises that same version, not the registry's latest.
    const row = (await panel.catalog()).connectors.find((entry) => entry.id === "fresh");
    expect(row?.install).toEqual({ kind: "layer", package: "@pontix/adapter-fresh", version: "1.1.0" });

    const response = await panel.install("fresh");

    expect(response.status).toBe(200);
    expect(layer.install).toHaveBeenCalledWith({ id: "fresh", version: "1.1.0" });
  });

  it.each([
    ["no_compatible_version", 409],
    ["registry_unavailable", 502],
    ["core_unknown", 500],
  ] as const)("shows %s in the row, offers no Install and installs nothing", async (reason, status) => {
    writeInspect({ install: "npm", installRoot: root("app") });
    const layer = fakeLayer();
    const panel = await start({ fetch: registry(["fresh"]), container: true, layer, compatibleVersion: async () => ({ ok: false, reason }) });

    const row = (await panel.catalog()).connectors.find((entry) => entry.id === "fresh");
    expect(row?.install).toEqual({ kind: "unfit", reason });

    const response = await panel.install("fresh");
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: reason });
    expect(layer.install).not.toHaveBeenCalled();
  });

  it("maps a refusal to its code, and installs nothing else", async () => {
    writeInspect({ install: "npm", installRoot: root("app") });
    const layer = fakeLayer();
    layer.install.mockRejectedValue(new LayerRefusal("dependency_changed", "it needs a new image"));
    const panel = await start({ fetch: registry(["fresh"]), container: true, layer });

    const response = await panel.install("fresh");

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ ok: false, error: "dependency_changed", message: "it needs a new image" });
    expect(layer.install).toHaveBeenCalledTimes(1);
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("answers a failed download as a gateway error", async () => {
    writeInspect({ install: "npm", installRoot: root("app") });
    const layer = fakeLayer();
    layer.install.mockRejectedValue(new LayerRefusal("network", "Could not reach the npm registry."));
    const panel = await start({ fetch: registry(["fresh"]), container: true, layer });

    expect((await panel.install("fresh")).status).toBe(502);
  });

  it("keeps every guard of the plain install: session, CSRF, an official id, and not already installed", async () => {
    writeInspect({ install: "npm", installRoot: root("app") });
    const layer = fakeLayer();
    const panel = await start({ fetch: registry(["fresh"], ["@pontix/cli"]), container: true, layer });

    expect((await panel.install("fresh", {})).status).toBe(401);
    expect((await panel.install("fresh", { cookie: panel.signedIn.cookie })).status).toBe(403);
    expect((await panel.install("cli")).status).toBe(404);
    expect((await panel.install("ghost")).status).toBe(404);

    writeLayerOnly("fresh");
    const again = await panel.install("fresh");
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "already_installed" });
    expect(layer.install).not.toHaveBeenCalled();
  });

  it("still answers 503 when the registry cannot be asked, installing nothing", async () => {
    writeInspect({ install: "npm", installRoot: root("app") });
    const layer = fakeLayer();
    const panel = await start({ fetch: offline(), container: true, layer });

    expect((await panel.install("fresh")).status).toBe(503);
    expect(layer.install).not.toHaveBeenCalled();
  });

  it("does not use the layer outside a container, even when one is handed in", async () => {
    writeInspect({ install: "npm", installRoot: root("app", ["pnpm-lock.yaml"]) });
    const layer = fakeLayer();
    const panel = await start({ fetch: registry(["fresh"]), container: false, layer });

    expect((await panel.catalog()).connectors.find((entry) => entry.id === "fresh")?.install).toMatchObject({ kind: "button" });
    expect((await panel.install("fresh")).status).toBe(200);
    expect(layer.install).not.toHaveBeenCalled();
  });
});
