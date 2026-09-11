import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * The layering this package was split into, checked rather than described.
 *
 * `server.ts` was 516 lines holding the options contract, the credential
 * pipeline, per-module startup, tool registration and the orchestration. It
 * also imported `report.ts`, which imported `ModuleStatus` back out of it — a
 * cycle that was harmless only because the import was type-only. A cycle is
 * exactly the kind of thing that creeps back one convenient import at a time,
 * so it is a test.
 */
function localImports(file: string): string[] {
  const source = readFileSync(join(HERE, file), "utf8");
  return [...source.matchAll(/from\s+"\.\/([\w-]+)\.js"/g)].map((match) => `${match[1] as string}.ts`);
}

function modules(): string[] {
  return readdirSync(HERE).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
}

describe("how this package is layered", () => {
  it("has no import cycle", () => {
    const graph = new Map(modules().map((file) => [file, localImports(file)]));
    const path: string[] = [];
    const done = new Set<string>();

    const walk = (file: string): void => {
      if (done.has(file)) return;
      const seen = path.indexOf(file);
      // Reported as the cycle it is, because "there is a cycle somewhere" is
      // not a thing anybody can act on.
      expect(seen, `cycle: ${[...path.slice(seen), file].join(" -> ")}`).toBe(-1);
      path.push(file);
      for (const next of graph.get(file) ?? []) walk(next);
      path.pop();
      done.add(file);
    };

    expect(graph.size).toBeGreaterThan(4);
    for (const file of graph.keys()) walk(file);
  });

  it("keeps the options contract at the bottom, where everything can read it", () => {
    // `options.ts` holds what the operator asked for and what may be served.
    // Anything it imported from this package could not then import it back.
    expect(localImports("options.ts")).toEqual([]);
  });

  it("keeps the orchestration out of everything it orchestrates", () => {
    // Nothing imports `server.ts` except the entry points. A helper reaching
    // back into it is how the cycle above came to exist the first time.
    const reaching = modules().filter(
      (file) => file !== "index.ts" && file !== "http.ts" && localImports(file).includes("server.ts"),
    );

    expect(reaching).toEqual([]);
  });
});
