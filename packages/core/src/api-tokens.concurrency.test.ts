import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiTokenStore } from "./api-tokens.js";

/**
 * The token file is changed by the CLI and by the panel, which are different
 * processes. These tests run the real store in real child processes: the source
 * is compiled once into a scratch folder, since Node cannot import the
 * TypeScript directly on every version this package supports.
 */

let work: string;
let compiled: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "pontix-tokens-procs-"));
  compiled = join(work, "compiled");
  mkdirSync(compiled);
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}');
  const source = dirname(fileURLToPath(import.meta.url));
  for (const name of readdirSync(source)) {
    if (!name.endsWith(".ts") || name.endsWith(".test.ts") || name.endsWith(".d.ts")) continue;
    const text = readFileSync(join(source, name), "utf8");
    const output = ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    writeFileSync(join(compiled, name.replace(/\.ts$/, ".js")), output.outputText);
  }
});

afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Runs `body` in a fresh Node process with the compiled store imported. */
function run(body: string): Promise<{ code: number | null; stderr: string }> {
  const script = join(work, `child-${Math.random().toString(16).slice(2)}.mjs`);
  writeFileSync(script, `import { ApiTokenStore } from ${JSON.stringify(join(compiled, "api-tokens.js"))};\n${body}`);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("close", (code) => resolve({ code, stderr }));
  });
}

describe("changing the token file from several processes", () => {
  it("loses no create when processes create at the same time", async () => {
    const path = join(work, "many.json");
    const each = 12;
    const body = (label: string): string => `
      const store = new ApiTokenStore(${JSON.stringify(path)}, { lock: { waitMs: 20000 } });
      for (let i = 0; i < ${each}; i += 1) store.create({ name: "${label}" + i, scope: { modules: "*", writes: false } });
    `;
    const results = await Promise.all(["a", "b", "c", "d"].map((label) => run(body(label))));
    for (const result of results) expect(result).toEqual({ code: 0, stderr: "" });

    const names = new ApiTokenStore(path).list().map((token) => token.name);
    expect(names).toHaveLength(4 * each);
    expect(new Set(names).size).toBe(4 * each);
  });

  it("does not bring a revoked token back when a create runs beside the revoke", async () => {
    const path = join(work, "revoke.json");
    const store = new ApiTokenStore(path);
    const doomed = store.create({ name: "doomed", scope: { modules: "*", writes: false } }).token.id;

    const creating = run(`
      const store = new ApiTokenStore(${JSON.stringify(path)}, { lock: { waitMs: 20000 } });
      for (let i = 0; i < 30; i += 1) store.create({ name: "new" + i, scope: { modules: "*", writes: false } });
    `);
    const revoking = run(`
      const store = new ApiTokenStore(${JSON.stringify(path)}, { lock: { waitMs: 20000 } });
      if (!store.revoke(${JSON.stringify(doomed)})) process.exit(3);
    `);
    const [created, revoked] = await Promise.all([creating, revoking]);

    expect(created.code).toBe(0);
    expect(revoked.code).toBe(0);
    const left = new ApiTokenStore(path).list();
    expect(left.map((token) => token.id)).not.toContain(doomed);
    expect(left).toHaveLength(30);
  });
});
