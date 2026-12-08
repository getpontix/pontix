import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger, type Adapter, type AdapterSession } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchModuleLayer } from "./watch-layer.js";

/**
 * Following `active.json` while the server runs. Self-contained fixtures, as in
 * registry-layer.test.ts: a baked copy in a temp workspace, a layer in a temp
 * directory, and `env` handed in so nothing touches `process.env`.
 */
const ID = "watchfix";
let root: string;
let layer: string;
let env: Record<string, string>;
let stop: () => void;
let replaced: Array<{ id: string; tag: string }>;
let refuse: Error | undefined;
let writes = 0;

const source = (tag: string, broken = false): string =>
  broken
    ? `throw new Error("boom while importing ${tag}");\n`
    : `export default { id: ${JSON.stringify(ID)}, tag: ${JSON.stringify(tag)}, tools: [], createSession: async () => ({}) };\n`;

const bake = (version: string): void => {
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture-workspace" }));
  const dir = join(root, "adapters", ID);
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: `@pontix/adapter-${ID}`, type: "module", main: "./dist/index.js", version }),
  );
  writeFileSync(join(dir, "dist", "index.js"), source("baked"));
};

/** Writes a layer version and activates it; the file's size differs each time so the stamp moves. */
const activate = (version: string, broken = false): void => {
  const dir = join(layer, `adapter-${ID}@${version}`);
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: `@pontix/adapter-${ID}`, version, type: "module" }));
  writeFileSync(join(dir, "dist", "index.js"), source(`layer-${version}`, broken));
  writeFileSync(join(layer, "active.json"), JSON.stringify({ [ID]: version }) + " ".repeat(writes++));
};
const rollback = (): void => writeFileSync(join(layer, "active.json"), "{}" + " ".repeat(writes++));

function watch(installed: readonly string[] = [ID], environment: Record<string, string> = env): void {
  stop = watchModuleLayer({
    installed,
    from: root,
    env: environment,
    pollMs: 10,
    logger: createLogger("error", "test"),
    replaceModule: async (id, adapter: Adapter<AdapterSession>) => {
      if (refuse !== undefined) throw refuse;
      replaced.push({ id, tag: (adapter as unknown as { tag: string }).tag });
    },
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pontix-watch-layer-"));
  layer = join(root, "modules");
  mkdirSync(layer);
  env = { PONTIX_MODULES_DIR: layer };
  replaced = [];
  refuse = undefined;
  writes = 0;
  bake("1.0.0");
});
afterEach(() => {
  stop?.();
  rmSync(root, { recursive: true, force: true });
});

describe("following the module layer", () => {
  it("swaps in the version that active.json now names", async () => {
    watch();
    activate("1.1.0");
    await vi.waitFor(() => expect(replaced).toEqual([{ id: ID, tag: "layer-1.1.0" }]));
  });

  it("swaps again for a newer version, once per change", async () => {
    watch();
    activate("1.1.0");
    await vi.waitFor(() => expect(replaced).toHaveLength(1));
    activate("1.2.0");
    await vi.waitFor(() => expect(replaced.map((r) => r.tag)).toEqual(["layer-1.1.0", "layer-1.2.0"]));
    await new Promise((done) => setTimeout(done, 60));
    expect(replaced).toHaveLength(2);
  });

  it("keeps the running adapter when the new version fails to load, and says so", async () => {
    const warn = vi.fn();
    stop = watchModuleLayer({
      installed: [ID],
      from: root,
      env,
      pollMs: 10,
      logger: { ...createLogger("error", "test"), warn } as ReturnType<typeof createLogger>,
      replaceModule: async (id, adapter) => {
        replaced.push({ id, tag: (adapter as unknown as { tag: string }).tag });
      },
    });
    activate("1.1.0", true);

    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect(replaced).toEqual([]);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/keeping the one that is running/);
    expect(JSON.stringify(warn.mock.calls[0]?.[1])).toMatch(/boom while importing/);
  });

  it("keeps the running adapter when the runtime refuses the swap, then recovers on the next change", async () => {
    refuse = new Error("refused");
    watch();
    activate("1.1.0");
    await new Promise((done) => setTimeout(done, 80));
    expect(replaced).toEqual([]);

    refuse = undefined;
    activate("1.2.0");
    await vi.waitFor(() => expect(replaced.map((r) => r.tag)).toEqual(["layer-1.2.0"]));
  });

  it("swaps back to the image's copy on rollback", async () => {
    activate("1.1.0");
    watch();
    // Started on the layer's version: nothing to do until it changes.
    rollback();
    await vi.waitFor(() => expect(replaced).toEqual([{ id: ID, tag: "baked" }]));
  });

  it("ignores ids the server does not have", async () => {
    watch(["other"]);
    activate("1.1.0");
    await new Promise((done) => setTimeout(done, 80));
    expect(replaced).toEqual([]);
  });

  it("does nothing when the layer changes but this module's entry did not", async () => {
    watch();
    writeFileSync(join(layer, "active.json"), JSON.stringify({ unrelated: "9.9.9" }));
    await new Promise((done) => setTimeout(done, 80));
    expect(replaced).toEqual([]);
  });

  it("starts no timer and swaps nothing when no layer is configured", async () => {
    const spy = vi.spyOn(globalThis, "setInterval");
    try {
      watch([ID], {});
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    activate("1.1.0");
    await new Promise((done) => setTimeout(done, 60));
    expect(replaced).toEqual([]);
  });
});
