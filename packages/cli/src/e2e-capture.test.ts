import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SecretStore } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { plantInstalledFixture, type InstalledFixture } from "./testing/installed-fixtures.js";

/**
 * `pontix capture` as a process, because what broke was the command-line
 * wiring: the unit tests of `capture()` could not have seen that `runCapture`
 * never built a store. The adapter is a real installed package that touches no
 * network, so nothing here depends on a service or on anybody's account.
 *
 * It requires `pnpm -r build` first: the CLI is spawned from `dist`.
 */
const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "../dist/index.js");
const KEY = "0123456789abcdef0123456789abcdef";

const run = (args: string[], env: NodeJS.ProcessEnv) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
    execFile(
      process.execPath,
      [CLI, ...args],
      // A clean environment, so a credential in the developer's shell cannot
      // make the store-only case pass for the wrong reason.
      { env: { PATH: process.env["PATH"] ?? "", ...env }, timeout: 15_000 },
      (error, stdout, stderr) =>
        done({ code: error === null ? 0 : ((error as { code?: number }).code ?? 1), stdout, stderr }),
    );
  });

let dir: string;
let keyDir: string;
let fixture: InstalledFixture;
let secretsPath: string;
let keyFile: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conduit-capture-e2e-"));
  // Apart from the store: the CLI refuses a key file that sits beside it.
  keyDir = mkdtempSync(join(tmpdir(), "conduit-capture-key-"));
  secretsPath = join(dir, "secrets.json");
  keyFile = join(keyDir, "pontix.key");
  writeFileSync(keyFile, KEY);

  fixture = plantInstalledFixture(
    "capture",
    `export default {
  id: "capture-probe",
  displayName: "Capture probe",
  homepage: "https://example.test",
  sourceKind: "private_api",
  category: "other",
  credentials: { fields: [{ name: "password", env: "PONTIX_CAPTURE_PROBE_PASSWORD", description: "", secret: true, required: true }] },
  tools: [],
  createSession: async () => ({ healthcheck: async () => {}, close: async () => {} }),
};
`,
  );
});
afterEach(() => {
  fixture.remove();
  rmSync(dir, { recursive: true, force: true });
  rmSync(keyDir, { recursive: true, force: true });
});

describe("pontix capture, as a process", () => {
  it("reads a credential that exists only in the store", async () => {
    // The adapter id in the store is the adapter's own, not the package's.
    SecretStore.open(secretsPath, KEY).set("capture-probe", "password", "stored-value");

    const result = await run(
      ["capture", fixture.id, "--secrets-file", secretsPath, "--secret-key-file", keyFile],
      {},
    );

    expect(result.stderr).not.toContain("Missing required credentials");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("capture-probe");
    expect(result.stdout + result.stderr).not.toContain("stored-value");
  });

  it("still works from the environment with no store at all", async () => {
    const result = await run(["capture", fixture.id, "--secrets-file", join(dir, "absent.json")], {
      PONTIX_CAPTURE_PROBE_PASSWORD: "env-value",
    });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("capture-probe");
  });

  it("still names what is missing when neither source has it", async () => {
    const result = await run(["capture", fixture.id, "--secrets-file", join(dir, "absent.json")], {});

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Missing required credentials: PONTIX_CAPTURE_PROBE_PASSWORD");
  });

  it("prints the report as JSON with --json, and refuses to combine it with --write", async () => {
    const json = await run(["capture", fixture.id, "--json", "--secrets-file", join(dir, "absent.json")], {
      PONTIX_CAPTURE_PROBE_PASSWORD: "env-value",
    });

    expect(json.code).toBe(0);
    const report = JSON.parse(json.stdout) as { module: string; login: { ok: boolean }; tools: unknown[] };
    expect(report.module).toBe("capture-probe");
    expect(report.login.ok).toBe(true);
    expect(report.tools).toEqual([]);
    expect(json.stdout + json.stderr).not.toContain("env-value");

    const both = await run(["capture", fixture.id, "--json", "--write", "--secrets-file", join(dir, "absent.json")], {
      PONTIX_CAPTURE_PROBE_PASSWORD: "env-value",
    });
    expect(both.code).toBe(1);
    expect(both.stderr).toContain("cannot be combined with --write");
  });

  it("leaves a mappers file alone, and says so, when there was nothing to collapse", async () => {
    const mappers = join(dir, "mappers.json");
    const compact = '{ "customer": { "kind": "object", "describe": "d", "fields": { "id": { "from": ["id"], "as": "text" } } } }\n';
    writeFileSync(mappers, compact);

    const result = await run(
      ["capture", fixture.id, "--write", "--mappers", mappers, "--secrets-file", join(dir, "absent.json")],
      { PONTIX_CAPTURE_PROBE_PASSWORD: "env-value" },
    );

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("nothing to collapse");
    expect(result.stdout).not.toContain("collapsed candidate lists");
    expect(readFileSync(mappers, "utf8")).toBe(compact);
  });
});
