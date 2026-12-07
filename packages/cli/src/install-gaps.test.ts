import { execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { installHint } from "./registry.js";
import { storeFor } from "./store.js";
import { formatSummary } from "./summary.js";
import { cliVersion } from "./version.js";

const run = promisify(execFile);
const manifest = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string };
const dirs: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "pontix-gaps-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("pontix --version", () => {
  it("prints the version from package.json", async () => {
    expect(cliVersion()).toBe(manifest.version);
    for (const flag of ["--version", "-v"]) {
      const { stdout } = await run(process.execPath, ["dist/index.js", flag], { timeout: 30_000 });
      expect(stdout.trim()).toBe(manifest.version);
    }
  });
});

describe("pontix inspect --summary", () => {
  it("is one line per module, and the default stays JSON", async () => {
    const summary = await run(process.execPath, ["dist/index.js", "inspect", "--summary"], { timeout: 30_000 });
    const lines = summary.stdout.trim().split("\n");
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((line) => /^[a-z][a-z0-9-]* \S+ \((npm|checkout|\?)\)/.test(line))).toBe(true);
    const json = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
    expect(JSON.parse(json.stdout)).toHaveProperty("modules");
  });

  it("names every required variable, and none that are optional", () => {
    const text = formatSummary({
      modules: [
        {
          id: "x",
          version: "1.0.0",
          install: "npm",
          credentials: [
            { env: "X_USER", required: true },
            { env: "X_TOKEN", required: true },
            { env: "X_OPT", required: false },
          ],
        },
      ],
      unavailable: [{ id: "y", problem: "broken" }],
    });
    expect(text).toBe("x 1.0.0 (npm)  needs: X_USER, X_TOKEN\ny  UNAVAILABLE: broken");
  });

  it("exits quietly with 0 when the reader closes the pipe", async () => {
    const child = spawn(process.execPath, ["dist/index.js", "inspect"], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    // Closed before the child writes anything, so the write is certain to hit a
    // closed pipe: without the handler the child dies on an unhandled EPIPE.
    child.stdout.destroy();
    const code = await new Promise<number | null>((done) => child.on("close", done));
    expect(code).toBe(0);
    expect(stderr).not.toMatch(/EPIPE/);
  });
});

describe("the install hint", () => {
  it("suggests npm for a global npm install and pnpm otherwise", () => {
    const root = scratch();
    const global = join(root, "lib", "node_modules", "@pontix", "cli", "dist");
    mkdirSync(global, { recursive: true });
    expect(installHint("@pontix/adapter-x", global)).toBe("npm install -g @pontix/adapter-x");
    const local = join(root, "project", "node_modules", "@pontix", "cli", "dist");
    mkdirSync(local, { recursive: true });
    expect(installHint("@pontix/adapter-x", local)).toBe("pnpm add @pontix/adapter-x");
  });
});

describe("the store for login", () => {
  it("is created for login when the file is not there yet, and still absent for readers", () => {
    const dir = scratch();
    const path = join(dir, "store", "secrets.json");
    const key = "0123456789abcdef0123456789abcdef0123456789abcdef";
    expect(storeFor(path, key, false)).toBeUndefined();
    expect(storeFor(path, undefined, true)).toBeUndefined();
    const store = storeFor(path, key, true);
    store?.set("x", "token", "t");
    expect(storeFor(path, key, false)?.get("x", "token")).toBe("t");
  });
});
