import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { defaultWebDir, resolveAsset } from "./assets.js";

const BUILT = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "web");

describe("serving the page's own code", () => {
  const dir = mkdtempSync(join(tmpdir(), "conduit-assets-"));
  mkdirSync(join(dir, "views"), { recursive: true });
  writeFileSync(join(dir, "main.js"), "export {};\n");
  writeFileSync(join(dir, "views", "modules.js"), "export {};\n");

  it("serves a module and one in its views directory", () => {
    expect(resolveAsset(dir, "main.js")).toBe(join(dir, "main.js"));
    expect(resolveAsset(dir, "views/modules.js")).toBe(join(dir, "views", "modules.js"));
  });

  it("refuses to climb out of the directory", () => {
    // The panel's own server code sits one level up. A request that reached it
    // would hand the reader the credential store's key handling.
    for (const name of ["../server.js", "../../package.json", "views/../../server.js", "/etc/passwd"]) {
      expect(resolveAsset(dir, name), name).toBeUndefined();
    }
  });

  it("refuses anything that is not a compiled module", () => {
    for (const name of ["main.ts", "main.js.map", "main.d.ts", "Main.js", "a/b/c.js", ""]) {
      expect(resolveAsset(dir, name), name).toBeUndefined();
    }
  });

  it("answers nothing for a name that matches but is not there", () => {
    expect(resolveAsset(dir, "missing.js")).toBeUndefined();
  });

  it("finds the built modules from source, which is where a test runs from", () => {
    // Under a test runner this file is `src/assets.ts` and `src/web` holds
    // TypeScript no browser can read, so the built copy is the answer.
    expect(defaultWebDir(join(dirname(fileURLToPath(import.meta.url))))).toBe(BUILT);
  });

  it("prefers the directory beside it, which is the layout of a real install", () => {
    const installed = mkdtempSync(join(tmpdir(), "conduit-installed-"));
    mkdirSync(join(installed, "web"), { recursive: true });
    writeFileSync(join(installed, "web", "main.js"), "export {};\n");

    expect(defaultWebDir(installed)).toBe(join(installed, "web"));
  });

  it("does not settle for an empty directory left by an interrupted build", () => {
    const half = mkdtempSync(join(tmpdir(), "conduit-half-"));
    mkdirSync(join(half, "web"), { recursive: true });

    // No main.js: choosing this would serve a page with no code and no error.
    expect(defaultWebDir(half)).toBe(join(half, "web"));
    expect(resolveAsset(defaultWebDir(half), "main.js")).toBeUndefined();
  });
});

describe("the boundary between the server and the browser", () => {
  it("ships nothing from outside web/ to the browser", () => {
    // `web/contract.ts` re-exports types from modules that read the filesystem,
    // so one shape cannot drift from the other. That is only safe because a
    // type-only import is erased: if one of them ever became a value import,
    // the browser would ask this server for `dist/modules.js` and get the code
    // that reads someone's credential store. This is the test that says so.
    const files = walk(BUILT);

    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const depth = file.slice(BUILT.length + 1).split("/").length - 1;
      for (const specifier of importsIn(readFileSync(file, "utf8"))) {
        const climbs = (specifier ?? "").split("/").filter((part) => part === "..").length;
        expect(specifier, file).toMatch(/^\./);
        expect(climbs, `${file} -> ${specifier ?? ""}`).toBeLessThanOrEqual(depth);
      }
    }
  });
});

/**
 * The modules a file imports.
 *
 * Read off lines that *are* imports rather than off every `from "…"` in the
 * file. A looser pattern read prose out of a doc comment — the words
 * `from "running and idle"` in a sentence — and failed on it, which is a test
 * reporting on itself rather than on the code. Its own function so that
 * mistake is itself testable.
 */
export function importsIn(source: string): string[] {
  return source
    .split("\n")
    .filter((line) => /^\s*(?:import|export)\b/.test(line))
    .flatMap((line) => [...line.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1] as string));
}

describe("reading a file's imports", () => {
  it("finds them", () => {
    expect(importsIn('import { a } from "./a.js";\nexport { b } from "../b.js";')).toEqual([
      "./a.js",
      "../b.js",
    ]);
  });

  it("ignores prose that happens to say from", () => {
    expect(importsIn('// cannot separate it from "running and idle"')).toEqual([]);
    expect(importsIn(' * taken from "the captured collection"')).toEqual([]);
  });
});

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? walk(join(dir, entry.name))
      : entry.name.endsWith(".js")
        ? [join(dir, entry.name)]
        : [],
  );
}
