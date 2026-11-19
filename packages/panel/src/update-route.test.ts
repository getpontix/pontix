import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPanel } from "./server.js";
import type { CommandRunner } from "./updater.js";
import { UpdateChecker } from "./updates.js";

/**
 * `POST /api/modules/:id/update`. The runner and the registry are stubs, so no
 * test here runs a package manager or touches a network.
 */

const PASSPHRASE = "a-long-enough-passphrase";
let dir: string;
let inspectFile: string;
let stop: () => Promise<void>;

function module(id: string, version: string, install: "npm" | "checkout", installRoot?: string) {
  return {
    id,
    package: `@pontix/adapter-${id}`,
    version,
    install,
    ...(installRoot === undefined ? {} : { installRoot }),
    displayName: id,
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: [],
    tools: [],
  };
}

function writeInspect(modules: unknown[]): void {
  writeFileSync(inspectFile, JSON.stringify({ modules }));
}

/** Plants an install root with the given marker files. */
function root(name: string, files: string[] = []): string {
  const path = join(dir, name);
  mkdirSync(join(path, "node_modules"), { recursive: true });
  for (const file of files) writeFileSync(join(path, file), "");
  return path;
}

interface Started {
  url: string;
  runner: ReturnType<typeof vi.fn>;
  fetcher: ReturnType<typeof vi.fn>;
  post: (id: string, headers?: Record<string, string>) => Promise<Response>;
  signedIn: { cookie: string; token: string };
}

async function start(
  run: (file: string, args: readonly string[], options: { cwd?: string }) => Promise<{ stdout: string; stderr: string }> = async () => ({ stdout: "", stderr: "" }),
  options: { container?: boolean; latest?: string } = {},
): Promise<Started> {
  const runner = vi.fn(run);
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ "dist-tags": { latest: options.latest ?? "0.2.0" } })));
  const cli = join(dir, "pontix");
  writeFileSync(cli, `#!/bin/sh\ncat "${inspectFile}"\n`, { mode: 0o755 });
  const { server, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: join(dir, "panel.json"),
    sources: { cli, envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
    port: 0,
    updates: new UpdateChecker({ fetch: fetcher as never }),
    container: options.container ?? false,
    runner: runner as unknown as CommandRunner,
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
  const signedIn = { cookie, token };
  return {
    url,
    runner,
    fetcher,
    signedIn,
    post: (id, headers = { cookie, "x-pontix-token": token }) =>
      fetch(`${url}/api/modules/${id}/update`, { method: "POST", headers }),
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-update-"));
  inspectFile = join(dir, "inspect.json");
});

afterEach(async () => {
  await stop?.();
  rmSync(dir, { recursive: true, force: true });
});

describe("POST /api/modules/:id/update", () => {
  it("refuses without a session, and without the CSRF header", async () => {
    writeInspect([module("alpha", "0.1.0", "npm", root("app"))]);
    const panel = await start();

    expect((await panel.post("alpha", {})).status).toBe(401);
    expect((await panel.post("alpha", { cookie: panel.signedIn.cookie })).status).toBe(403);
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("answers 404 for a module that does not exist and 404 for a malformed id", async () => {
    writeInspect([module("alpha", "0.1.0", "npm", root("app"))]);
    const panel = await start();

    expect((await panel.post("ghost")).status).toBe(404);
    expect((await panel.post("..%2Fetc")).status).toBe(404);
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("refuses a checkout install", async () => {
    writeInspect([module("beta", "0.1.0", "checkout")]);
    const panel = await start();

    const response = await panel.post("beta");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "not_npm_install" });
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("refuses inside a container", async () => {
    writeInspect([module("alpha", "0.1.0", "npm", root("app"))]);
    const panel = await start(undefined, { container: true });

    const response = await panel.post("alpha");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "container" });
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("refuses when the installed version is already the latest, or ahead of it", async () => {
    writeInspect([module("alpha", "0.2.0", "npm", root("app")), module("ahead", "0.3.0", "npm", root("app2"))]);
    const panel = await start();

    for (const id of ["alpha", "ahead"]) {
      const response = await panel.post(id);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: "no_update" });
    }
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("refuses an install whose directory is unknown", async () => {
    writeInspect([module("alpha", "0.1.0", "npm")]);
    const panel = await start();

    expect(await (await panel.post("alpha")).json()).toMatchObject({ error: "no_package" });
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("refuses yarn projects and says what to run instead", async () => {
    writeInspect([module("alpha", "0.1.0", "npm", root("app", ["yarn.lock"]))]);
    const panel = await start();

    const response = await panel.post("alpha");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: "yarn_unsupported",
      message: "Update with yarn: yarn add @pontix/adapter-alpha@0.2.0",
    });
    expect(panel.runner).not.toHaveBeenCalled();
  });

  it("runs npm install in the install root for a local project, with an argv and a timeout", async () => {
    const app = root("app", ["package.json", "package-lock.json"]);
    writeInspect([module("alpha", "0.1.0", "npm", app)]);
    const panel = await start(async (file) => {
      if (file === "npm") return { stdout: join(dir, "nowhere"), stderr: "" };
      return { stdout: "", stderr: "" };
    });

    const response = await panel.post("alpha");
    expect(response.status).toBe(200);
    const installs = panel.runner.mock.calls.filter((call) => call[1][0] === "install");
    expect(installs).toHaveLength(1);
    expect(installs[0]).toEqual([
      "npm",
      ["install", "--no-audit", "--no-fund", "@pontix/adapter-alpha@0.2.0"],
      { cwd: app, timeout: 180_000 },
    ]);
  });

  it("runs a global npm install when the root is the global prefix's lib directory", async () => {
    const prefix = join(dir, "g");
    mkdirSync(join(prefix, "lib", "node_modules"), { recursive: true });
    writeInspect([module("alpha", "0.1.0", "npm", join(prefix, "lib"))]);
    const panel = await start(async (_file, args) => ({ stdout: args[0] === "prefix" ? prefix : "", stderr: "" }));

    expect((await panel.post("alpha")).status).toBe(200);
    const install = panel.runner.mock.calls.find((call) => call[1][0] === "install");
    expect(install?.[1]).toEqual(["install", "--global", "--no-audit", "--no-fund", "@pontix/adapter-alpha@0.2.0"]);
    expect(install?.[2]).not.toHaveProperty("cwd");
  });

  it("refuses rather than running a local install where npm's global prefix cannot be read and there is no project", async () => {
    // A global lib directory whose `npm prefix -g` lookup failed: no
    // package.json, so a local `npm install` there would prune it.
    const prefix = join(dir, "g");
    mkdirSync(join(prefix, "lib", "node_modules"), { recursive: true });
    writeInspect([module("alpha", "0.1.0", "npm", join(prefix, "lib"))]);
    const panel = await start(async (_file, args) => {
      if (args[0] === "prefix") throw new Error("npm prefix -g failed");
      return { stdout: "", stderr: "" };
    });

    const response = await panel.post("alpha");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "install_root_unknown" });
    expect(panel.runner.mock.calls.filter((call) => call[1][0] === "install")).toHaveLength(0);
  });

  it("uses pnpm when the root has a pnpm lockfile", async () => {
    const app = root("app", ["pnpm-lock.yaml"]);
    writeInspect([module("alpha", "0.1.0", "npm", app)]);
    const panel = await start();

    expect((await panel.post("alpha")).status).toBe(200);
    expect(panel.runner).toHaveBeenCalledTimes(1);
    expect(panel.runner).toHaveBeenCalledWith("pnpm", ["add", "@pontix/adapter-alpha@0.2.0"], {
      cwd: app,
      timeout: 180_000,
    });
  });

  it("allows one update per module at a time", async () => {
    writeInspect([module("alpha", "0.1.0", "npm", root("app", ["pnpm-lock.yaml"]))]);
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => {
      release = done;
    });
    const panel = await start(async () => {
      await held;
      return { stdout: "", stderr: "" };
    });

    const first = panel.post("alpha");
    await vi.waitFor(() => expect(panel.runner).toHaveBeenCalledTimes(1));
    const second = await panel.post("alpha");
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ error: "update_in_progress" });

    release();
    expect((await first).status).toBe(200);
    expect(panel.runner).toHaveBeenCalledTimes(1);
  });

  it("answers 502 with the tail of stderr when the install fails", async () => {
    writeInspect([module("alpha", "0.1.0", "npm", root("app", ["pnpm-lock.yaml"]))]);
    const stderr = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n");
    const panel = await start(async () => {
      throw Object.assign(new Error("Command failed: pnpm add"), { stdout: "", stderr });
    });

    const response = await panel.post("alpha");
    expect(response.status).toBe(502);
    const body = (await response.json()) as { error: string; output: string };
    expect(body.error).toBe("update_failed");
    expect(body.output.split("\n")).toHaveLength(20);
    expect(body.output.endsWith("line 40")).toBe(true);
    expect(body.output).not.toContain("line 20\n");
  });

  it("on success answers the refreshed version, flags the restart and drops the cached registry answer", async () => {
    writeInspect([module("alpha", "0.1.0", "npm", root("app", ["pnpm-lock.yaml"]))]);
    const panel = await start(async () => {
      writeInspect([module("alpha", "0.2.0", "npm", join(dir, "app"))]);
      return { stdout: "", stderr: "" };
    });

    // Warm the cache.
    await fetch(`${panel.url}/api/updates`, { headers: { cookie: panel.signedIn.cookie } });
    const before = panel.fetcher.mock.calls.length;

    const response = await panel.post("alpha");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      id: "alpha",
      from: "0.1.0",
      to: "0.2.0",
      version: "0.2.0",
      restartRequired: true,
    });

    await fetch(`${panel.url}/api/updates`, { headers: { cookie: panel.signedIn.cookie } });
    expect(panel.fetcher.mock.calls.length).toBeGreaterThan(before);
  });
});

describe("GET /api/updates, command", () => {
  it("names the command the button will run, and the manual step for yarn", async () => {
    writeInspect([
      module("alpha", "0.1.0", "npm", root("app", ["pnpm-lock.yaml"])),
      module("yarned", "0.1.0", "npm", root("app2", ["yarn.lock"])),
    ]);
    const panel = await start();

    const answer = (await (
      await fetch(`${panel.url}/api/updates`, { headers: { cookie: panel.signedIn.cookie } })
    ).json()) as { updates: Record<string, { command?: string; manual?: string }> };
    expect(answer.updates["alpha"]?.command).toBe("pnpm add @pontix/adapter-alpha@0.2.0");
    expect(answer.updates["yarned"]?.manual).toContain("yarn add @pontix/adapter-yarned@0.2.0");
    expect(panel.runner).not.toHaveBeenCalled();
  });
});
