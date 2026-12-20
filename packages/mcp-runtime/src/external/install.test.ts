import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpInstallError, installStdioServer, mcpServersDir, type CommandRunner, type InstallRequest } from "./install.js";

const INTEGRITY = `sha512-${"A".repeat(86)}==`;
const OTHER = `sha512-${"B".repeat(86)}==`;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pontix-install-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

interface FakeNpm {
  readonly run: CommandRunner;
  readonly calls: { command: string; args: readonly string[]; cwd: string; env: Readonly<Record<string, string>> }[];
}

interface FakeOptions {
  readonly integrity?: string;
  readonly bin?: unknown;
  /** Files the package ships, relative to its directory. */
  readonly files?: Record<string, string>;
  readonly fail?: number;
  readonly pkg?: string;
  readonly engines?: unknown;
}

/** Plays npm: writes what a real install would leave, without touching the network. */
function fakeNpm({ integrity = INTEGRITY, bin = { tool: "bin/tool.js" }, files = { "bin/tool.js": "console.log(1)\n" }, fail, pkg = "some-mcp", engines }: FakeOptions = {}): FakeNpm {
  const calls: FakeNpm["calls"] = [];
  const run: CommandRunner = async (command, args, { cwd, env }) => {
    calls.push({ command, args, cwd, env });
    if (fail !== undefined) return { code: fail, stderr: "boom: ECONNREFUSED" };
    if (args[0] === "ci" && !existsSync(join(cwd, "package-lock.json"))) return { code: 1, stderr: "npm ci needs a lockfile" };
    const pkgDir = join(cwd, "node_modules", ...pkg.split("/"));
    await mkdir(pkgDir, { recursive: true });
    await writeFile(join(pkgDir, "package.json"), JSON.stringify({ name: pkg, bin, ...(engines === undefined ? {} : { engines }) }));
    for (const [path, body] of Object.entries(files)) {
      await mkdir(join(pkgDir, path, ".."), { recursive: true });
      await writeFile(join(pkgDir, path), body);
    }
    await writeFile(join(cwd, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: { "": {}, [`node_modules/${pkg}`]: { version: "1.0.0", integrity } } }));
    return { code: 0, stderr: "" };
  };
  return { run, calls };
}

const request = (extra: Partial<InstallRequest> = {}): InstallRequest => ({ serverId: "dokploy", package: "some-mcp", version: "1.0.0", ...extra });

describe("installStdioServer", () => {
  it("installs with --ignore-scripts, a minimal env and an args array, and reports the observed integrity", async () => {
    const npm = fakeNpm();
    const secretEnv = { PONTIX_SECRET_KEY: "k", FIXTURE_TOKEN: "t", PATH: "/usr/bin", HTTPS_PROXY: "http://proxy" };
    const result = await installStdioServer(request(), { rootDir: root, run: npm.run, env: secretEnv });

    expect(npm.calls).toHaveLength(1);
    const call = npm.calls[0]!;
    expect(call.command).toBe("npm");
    expect(call.args[0]).toBe("install");
    expect(call.args).toContain("--ignore-scripts");
    expect(call.args).toContain("--omit=dev");
    expect(Object.keys(call.env).sort()).toEqual(["HOME", "HTTPS_PROXY", "PATH", "npm_config_cache"]);
    expect(call.env["HOME"]).toBe(join(root, "dokploy", ".npm-home"));
    // npm runs in a staging directory, never in the final one.
    expect(call.cwd).not.toBe(join(root, "dokploy", "1.0.0"));

    expect(result.reused).toBe(false);
    expect(result.integrity).toBe(INTEGRITY);
    expect(result.command).toBe(process.execPath);
    expect(result.args).toEqual([result.entry]);
    expect(result.entry.endsWith(join("1.0.0", "node_modules", "some-mcp", "bin", "tool.js"))).toBe(true);
    expect(existsSync(join(root, "dokploy", "1.0.0", "package-lock.json"))).toBe(true);
    // Nothing is left behind next to the install but the npm home.
    expect(existsSync(join(root, "dokploy", ".npm-home"))).toBe(true);
  });

  it("accepts a matching pin", async () => {
    const result = await installStdioServer(request({ integrity: INTEGRITY }), { rootDir: root, run: fakeNpm().run });
    expect(result.integrity).toBe(INTEGRITY);
  });

  it("removes the install and fails on an integrity mismatch", async () => {
    const npm = fakeNpm({ integrity: OTHER });
    const error = await installStdioServer(request({ integrity: INTEGRITY }), { rootDir: root, run: npm.run }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(McpInstallError);
    expect((error as McpInstallError).kind).toBe("integrity_mismatch");
    expect(existsSync(join(root, "dokploy", "1.0.0"))).toBe(false);
    const leftovers = (await import("node:fs/promises")).readdir(join(root, "dokploy"));
    expect((await leftovers).filter((n) => n.startsWith(".staging"))).toEqual([]);
  });

  it("reuses a completed install without running npm", async () => {
    const npm = fakeNpm();
    await installStdioServer(request(), { rootDir: root, run: npm.run });
    const again = await installStdioServer(request(), { rootDir: root, run: npm.run });
    expect(npm.calls).toHaveLength(1);
    expect(again.reused).toBe(true);
    expect(again.integrity).toBe(INTEGRITY);
  });

  it("checks a pin added after the install, and removes the install when it disagrees", async () => {
    const npm = fakeNpm();
    await installStdioServer(request(), { rootDir: root, run: npm.run });
    const error = await installStdioServer(request({ integrity: OTHER }), { rootDir: root, run: npm.run }).catch((e: unknown) => e);
    expect((error as McpInstallError).kind).toBe("integrity_mismatch");
    expect(npm.calls).toHaveLength(1);
    expect(existsSync(join(root, "dokploy", "1.0.0"))).toBe(false);
  });

  it("rebuilds an incomplete install with npm ci and the kept lockfile", async () => {
    const npm = fakeNpm();
    await installStdioServer(request(), { rootDir: root, run: npm.run });
    // The marker is the last thing written; without it the install is not trusted.
    await rm(join(root, "dokploy", "1.0.0", ".pontix-install.json"));
    await rm(join(root, "dokploy", "1.0.0", "node_modules"), { recursive: true });

    const again = await installStdioServer(request(), { rootDir: root, run: npm.run });
    expect(npm.calls.map((c) => c.args[0])).toEqual(["install", "ci"]);
    expect(npm.calls[1]!.args).toContain("--ignore-scripts");
    expect(again.reused).toBe(false);
    expect(await readFile(join(root, "dokploy", "1.0.0", ".pontix-install.json"), "utf8")).toContain(INTEGRITY);
  });

  describe("engines.node", () => {
    it("reports a package that declares a newer Node than the one running, and still installs it", async () => {
      const npm = fakeNpm({ engines: { node: ">=24" } });
      const result = await installStdioServer(request(), { rootDir: root, run: npm.run, nodeVersion: "22.22.1" });
      expect(result.nodeMismatch).toEqual({ required: ">=24", running: "22.22.1" });
      expect(existsSync(result.entry)).toBe(true);
      // A completed install that is found again says the same: the notice is not only for the first start.
      const again = await installStdioServer(request(), { rootDir: root, run: npm.run, nodeVersion: "22.22.1" });
      expect(again.reused).toBe(true);
      expect(again.nodeMismatch).toEqual({ required: ">=24", running: "22.22.1" });
    });
    it("says nothing when the running Node fits, or the package declares none", async () => {
      const fits = await installStdioServer(request(), { rootDir: root, run: fakeNpm({ engines: { node: ">=20" } }).run, nodeVersion: "22.22.1" });
      expect(fits.nodeMismatch).toBeUndefined();
      const none = await installStdioServer(request({ serverId: "other" }), { rootDir: root, run: fakeNpm().run, nodeVersion: "22.22.1" });
      expect(none.nodeMismatch).toBeUndefined();
    });
    it("says nothing about a range it cannot read, or an engines field of the wrong shape", async () => {
      for (const [i, engines] of [{ node: "18 - 20" }, { node: 24 }, "node", null].entries()) {
        const result = await installStdioServer(request({ serverId: `odd-${i}` }), { rootDir: root, run: fakeNpm({ engines }).run, nodeVersion: "22.22.1" });
        expect(result.nodeMismatch).toBeUndefined();
      }
    });
    it("cuts a very long declared range", async () => {
      const result = await installStdioServer(request(), { rootDir: root, run: fakeNpm({ engines: { node: `>=99${" ".repeat(200)}` } }).run, nodeVersion: "22.22.1" });
      expect(result.nodeMismatch?.required.length).toBeLessThanOrEqual(80);
    });
  });

  it("does not trust a half-written install: no marker means npm runs", async () => {
    await mkdir(join(root, "dokploy", "1.0.0", "node_modules", "some-mcp"), { recursive: true });
    await writeFile(join(root, "dokploy", "1.0.0", "node_modules", "some-mcp", "package.json"), "{}");
    const npm = fakeNpm();
    const result = await installStdioServer(request(), { rootDir: root, run: npm.run });
    expect(npm.calls).toHaveLength(1);
    expect(result.reused).toBe(false);
  });

  it("two concurrent installs of one version run npm once and share the result", async () => {
    const npm = fakeNpm();
    const [a, b] = await Promise.all([
      installStdioServer(request(), { rootDir: root, run: npm.run }),
      installStdioServer(request(), { rootDir: root, run: npm.run }),
    ]);
    // Serialized in this process: the second finds the first's complete install.
    expect(npm.calls).toHaveLength(1);
    expect([a.reused, b.reused].sort()).toEqual([false, true]);
    expect(a.entry).toBe(b.entry);
    expect(existsSync(a.entry)).toBe(true);
  });

  it("never deletes a complete install that another process put in place just before the rename", async () => {
    const npm = fakeNpm();
    const final = join(root, "dokploy", "1.0.0");
    const hooks = {
      // The interleaving that broke: between this install's checks and its
      // rename, another process finishes the same version.
      beforeRename: async () => {
        await mkdir(join(final, "node_modules", "some-mcp", "bin"), { recursive: true });
        await writeFile(join(final, "node_modules", "some-mcp", "package.json"), JSON.stringify({ name: "some-mcp", bin: { tool: "bin/tool.js" } }));
        await writeFile(join(final, "node_modules", "some-mcp", "bin", "tool.js"), "");
        await writeFile(join(final, "winner.txt"), "mine");
        await writeFile(join(final, ".pontix-install.json"), JSON.stringify({ package: "some-mcp", version: "1.0.0", integrity: INTEGRITY }));
      },
    };
    const result = await installStdioServer(request(), { rootDir: root, run: npm.run, hooks });
    expect(result.reused).toBe(true);
    expect(await readFile(join(final, "winner.txt"), "utf8")).toBe("mine");
    expect((await readdir(join(root, "dokploy"))).filter((n) => n.startsWith(".staging") || n.startsWith(".trash"))).toEqual([]);
  });

  it("moves an incomplete leftover aside and publishes over it", async () => {
    const npm = fakeNpm();
    const final = join(root, "dokploy", "1.0.0");
    let planted = false;
    const hooks = {
      beforeRename: async () => {
        if (planted) return;
        planted = true;
        await mkdir(final, { recursive: true });
        await writeFile(join(final, "junk.txt"), "half");
      },
    };
    const result = await installStdioServer(request(), { rootDir: root, run: npm.run, hooks });
    expect(result.reused).toBe(false);
    expect(existsSync(join(final, "junk.txt"))).toBe(false);
    expect(existsSync(join(final, ".pontix-install.json"))).toBe(true);
    expect((await readdir(join(root, "dokploy"))).filter((n) => n.startsWith(".trash"))).toEqual([]);
  });

  it("reports a filesystem failure on the rename as fs_failed, not as another install in the way", async () => {
    const hooks = {
      // Makes the rename fail with ENOENT: the staging directory is gone.
      beforeRename: async () => {
        for (const name of await readdir(join(root, "dokploy"))) {
          if (name.startsWith(".staging")) await rm(join(root, "dokploy", name), { recursive: true });
        }
      },
    };
    const error = await installStdioServer(request(), { rootDir: root, run: fakeNpm().run, hooks }).catch((e: unknown) => e);
    expect((error as McpInstallError).kind).toBe("fs_failed");
    expect((error as McpInstallError).message).toContain("ENOENT");
  });

  it("reports an install that cannot be read back as install_incomplete, not npm_failed", async () => {
    const hooks = {
      // The marker vanishes between the rename and the read-back.
      afterPublish: async () => rm(join(root, "dokploy", "1.0.0", ".pontix-install.json")),
    };
    const error = await installStdioServer(request(), { rootDir: root, run: fakeNpm().run, hooks }).catch((e: unknown) => e);
    expect((error as McpInstallError).kind).toBe("install_incomplete");
  });

  it("creates what it keeps for a server with mode 0700", async () => {
    if (process.platform === "win32") return;
    await installStdioServer(request(), { rootDir: join(root, "fresh"), run: fakeNpm().run });
    for (const dir of [join(root, "fresh", "dokploy"), join(root, "fresh", "dokploy", "1.0.0"), join(root, "fresh", "dokploy", ".npm-home")]) {
      expect((await stat(dir)).mode & 0o777).toBe(0o700);
    }
  });

  it("reports npm's failure with its output and keeps nothing", async () => {
    const error = await installStdioServer(request(), { rootDir: root, run: fakeNpm({ fail: 1 }).run }).catch((e: unknown) => e);
    expect((error as McpInstallError).kind).toBe("npm_failed");
    expect((error as McpInstallError).message).toContain("ECONNREFUSED");
    expect(existsSync(join(root, "dokploy", "1.0.0"))).toBe(false);
  });

  it("refuses names that could escape the directory or are not exact", async () => {
    const run = fakeNpm().run;
    for (const bad of [
      request({ serverId: "../evil" }),
      request({ package: "../../etc" }),
      request({ package: "a b" }),
      request({ version: "^1.0.0" }),
      request({ version: "latest" }),
      request({ integrity: "md5-abc" }),
    ]) {
      const error = await installStdioServer(bad, { rootDir: root, run }).catch((e: unknown) => e);
      expect((error as McpInstallError).kind).toBe("invalid_request");
    }
  });

  it("handles a scoped package", async () => {
    const npm = fakeNpm({ pkg: "@scope/mcp", bin: { run: "cli.js" }, files: { "cli.js": "" } });
    const result = await installStdioServer(request({ package: "@scope/mcp" }), { rootDir: root, run: npm.run });
    expect(result.integrity).toBe(INTEGRITY);
    expect(result.entry.endsWith(join("node_modules", "@scope", "mcp", "cli.js"))).toBe(true);
  });
});

describe("bin resolution", () => {
  it("takes the only bin", async () => {
    const result = await installStdioServer(request(), { rootDir: root, run: fakeNpm({ bin: { only: "a.js" }, files: { "a.js": "" } }).run });
    expect(result.entry.endsWith("a.js")).toBe(true);
  });

  it("takes a string bin", async () => {
    const result = await installStdioServer(request(), { rootDir: root, run: fakeNpm({ bin: "run.js", files: { "run.js": "" } }).run });
    expect(result.entry.endsWith("run.js")).toBe(true);
  });

  it("needs a name when there are several, and honours it", async () => {
    const opts = { bin: { a: "a.js", b: "b.js" }, files: { "a.js": "", "b.js": "" } };
    const ambiguous = await installStdioServer(request(), { rootDir: root, run: fakeNpm(opts).run }).catch((e: unknown) => e);
    expect((ambiguous as McpInstallError).kind).toBe("bin_ambiguous");
    expect((ambiguous as McpInstallError).message).toContain("a, b");

    const chosen = await installStdioServer(request({ bin: "b" }), { rootDir: root, run: fakeNpm(opts).run });
    expect(chosen.entry.endsWith("b.js")).toBe(true);
  });

  it("names the choices when the asked bin does not exist, and when there is none", async () => {
    const missing = await installStdioServer(request({ bin: "zzz" }), { rootDir: root, run: fakeNpm().run }).catch((e: unknown) => e);
    expect((missing as McpInstallError).kind).toBe("bin_missing");
    expect((missing as McpInstallError).message).toContain("tool");
    const none = await installStdioServer(request(), { rootDir: join(root, "two"), run: fakeNpm({ bin: null }).run }).catch((e: unknown) => e);
    expect((none as McpInstallError).kind).toBe("bin_missing");
  });

  it("refuses a bin that points outside the install", async () => {
    const outside = join(root, "outside.js");
    await writeFile(outside, "");
    const run: CommandRunner = async (command, args, options) => {
      const result = await fakeNpm({ bin: { tool: "link.js" }, files: {} }).run(command, args, options);
      await symlink(outside, join(options.cwd, "node_modules", "some-mcp", "link.js"));
      return result;
    };
    const escaped = await installStdioServer(request(), { rootDir: join(root, "r"), run }).catch((e: unknown) => e);
    expect((escaped as McpInstallError).kind).toBe("bin_unsafe");

    const climbing = await installStdioServer(request({ serverId: "other" }), {
      rootDir: join(root, "r"),
      run: fakeNpm({ bin: { tool: "../../../../../outside.js" }, files: {} }).run,
    }).catch((e: unknown) => e);
    expect((climbing as McpInstallError).kind).toBe("bin_unsafe");
  });

  it("runs an extensionless bin with a node shebang through node, and anything else directly", async () => {
    const node = await installStdioServer(request(), { rootDir: join(root, "a"), run: fakeNpm({ bin: { t: "cli" }, files: { cli: "#!/usr/bin/env node\n" } }).run });
    expect(node.command).toBe(process.execPath);
    const other = await installStdioServer(request(), { rootDir: join(root, "b"), run: fakeNpm({ bin: { t: "cli" }, files: { cli: "#!/bin/sh\n" } }).run });
    expect(other.command).toBe(other.entry);
    expect(other.args).toEqual([]);
  });
});

describe("mcpServersDir", () => {
  it("follows the module layer's convention", () => {
    expect(mcpServersDir({ PONTIX_MCP_SERVERS_DIR: "/x" })).toBe("/x");
    expect(mcpServersDir({ PONTIX_DATA_DIR: "/data" })).toBe(join("/data", "mcp-servers"));
    expect(mcpServersDir({})).toBeUndefined();
  });
});
