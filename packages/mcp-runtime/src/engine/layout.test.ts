import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ENGINE = dirname(fileURLToPath(import.meta.url));

/**
 * The engine is a protocol-free core, checked rather than promised.
 *
 * It runs tools for MCP today and is meant to run them for other access paths
 * later. One convenient import of the MCP SDK, in the engine or in a file it
 * reaches, would tie it to one protocol again without any test noticing, so the
 * imports are walked: every one reachable from `index.ts` through relative
 * paths, type-only ones included.
 */
const ALLOWED_PACKAGES = new Set(["@pontix/core", "zod"]);

/** Every `from "x"`, `import "x"`, `import("x")` and `export ... from "x"` in a file. */
function specifiers(source: string): string[] {
  const found = [...source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)];
  return found.map((match) => match[1] as string);
}

function packageOf(specifier: string): string {
  const parts = specifier.replace(/^node:/, "").split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] as string);
}

/** Where a relative import lands, in the `.ts` the build compiles it from. */
function resolveLocal(from: string, specifier: string): string {
  const target = resolve(dirname(from), specifier);
  return existsSync(target.replace(/\.js$/, ".ts")) ? target.replace(/\.js$/, ".ts") : target;
}

interface Reached {
  readonly files: string[];
  readonly imports: Array<{ file: string; specifier: string }>;
}

function reachableFrom(entry: string): Reached {
  const files: string[] = [];
  const imports: Array<{ file: string; specifier: string }> = [];
  const pending = [entry];
  while (pending.length > 0) {
    const file = pending.pop() as string;
    if (files.includes(file)) continue;
    files.push(file);
    for (const specifier of specifiers(readFileSync(file, "utf8"))) {
      imports.push({ file, specifier });
      if (specifier.startsWith(".")) pending.push(resolveLocal(file, specifier));
    }
  }
  return { files, imports };
}

function verdicts({ imports }: Reached): string[] {
  const builtins = new Set(builtinModules);
  const problems: string[] = [];
  for (const { file, specifier } of imports) {
    const where = relative(ENGINE, file);
    if (specifier.startsWith(".")) {
      const landed = relative(ENGINE, resolveLocal(file, specifier));
      if (landed.startsWith("..")) problems.push(`${where} reaches outside the engine: ${specifier}`);
      continue;
    }
    const pkg = packageOf(specifier);
    if (pkg.startsWith("@modelcontextprotocol")) problems.push(`${where} imports the MCP SDK: ${specifier}`);
    else if (!ALLOWED_PACKAGES.has(pkg) && !builtins.has(pkg)) problems.push(`${where} imports ${specifier}, which the engine may not depend on`);
  }
  return problems;
}

describe("how the engine is layered", () => {
  it("reaches no protocol and nothing outside its own directory", () => {
    const reached = reachableFrom(join(ENGINE, "index.ts"));

    // Something was walked: a regex that stopped matching would pass this test for nothing.
    expect(reached.files.length).toBeGreaterThan(4);
    expect(reached.imports.length).toBeGreaterThan(8);
    expect(verdicts(reached)).toEqual([]);
  });

  it("would notice an import of the MCP SDK, or of a file outside the engine", () => {
    const entry = join(ENGINE, "index.ts");
    const reached = reachableFrom(entry);

    const sdk = { ...reached, imports: [...reached.imports, { file: entry, specifier: "@modelcontextprotocol/sdk/server/mcp.js" }] };
    const outside = { ...reached, imports: [...reached.imports, { file: entry, specifier: "../options.js" }] };
    const stranger = { ...reached, imports: [...reached.imports, { file: entry, specifier: "left-pad" }] };

    expect(verdicts(sdk)).toEqual(["index.ts imports the MCP SDK: @modelcontextprotocol/sdk/server/mcp.js"]);
    expect(verdicts(outside)).toEqual(["index.ts reaches outside the engine: ../options.js"]);
    expect(verdicts(stranger)).toEqual(["index.ts imports left-pad, which the engine may not depend on"]);
  });

  it("sees an import written on several lines and one that is type-only", () => {
    expect(specifiers('import type { A } from "./a.js";\nexport {\n  b,\n} from "./b.js";\nconst c = await import("./c.js");\nimport "./d.js";')).toEqual([
      "./a.js",
      "./b.js",
      "./c.js",
      "./d.js",
    ]);
  });
});
