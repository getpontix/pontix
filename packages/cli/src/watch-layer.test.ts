import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger, type Adapter, type AdapterSession } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveAdapterEntry, type AdapterEntry } from "./registry.js";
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
/** Every adapter handed to replaceModule, whether or not it was refused. */
let attempts: string[];
let warn: ReturnType<typeof vi.fn>;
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

/** What a server that loaded `ids` right now would have imported. */
function baseline(ids: readonly string[] = [ID], environment: Record<string, string> = env): Map<string, AdapterEntry> {
  const entries = new Map<string, AdapterEntry>();
  for (const id of ids) {
    try {
      entries.set(id, resolveAdapterEntry(id, root, environment));
    } catch {
      // Not an adapter this fixture has: nothing was loaded for it.
    }
  }
  return entries;
}

function watch(
  loaded: ReadonlyMap<string, AdapterEntry> = baseline(),
  environment: Record<string, string> = env,
): void {
  stop = watchModuleLayer({
    loaded,
    from: root,
    env: environment,
    pollMs: 10,
    logger: { ...createLogger("error", "test"), warn } as ReturnType<typeof createLogger>,
    replaceModule: async (id, adapter: Adapter<AdapterSession>) => {
      const tag = (adapter as unknown as { tag: string }).tag;
      attempts.push(tag);
      if (refuse !== undefined) throw refuse;
      replaced.push({ id, tag });
    },
  });
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pontix-watch-layer-"));
  layer = join(root, "modules");
  mkdirSync(layer);
  env = { PONTIX_MODULES_DIR: layer };
  replaced = [];
  refuse = undefined;
  attempts = [];
  warn = vi.fn();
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
    await sleep(60);
    expect(replaced).toHaveLength(2);
  });

  it("notices a version activated between loading the adapters and starting the watcher", async () => {
    // What the server imported, before the layer changed...
    const loaded = baseline();
    activate("1.1.0");
    // ...and the watcher starts after the stamp already moved: nothing changes
    // afterwards, so only comparing with what was loaded can see it.
    watch(loaded);
    await vi.waitFor(() => expect(replaced).toEqual([{ id: ID, tag: "layer-1.1.0" }]));
  });

  it("keeps the running adapter when the new version fails to load, says so once, and keeps trying", async () => {
    watch();
    activate("1.1.0", true);

    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    await sleep(150);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(replaced).toEqual([]);
    expect(String(warn.mock.calls[0]?.[0])).toBe(
      `could not load module layer version 1.1.0 of ${ID}; still running the image's copy`,
    );
    expect(JSON.stringify(warn.mock.calls[0]?.[1])).toMatch(/boom while importing/);
  });

  it("retries a version that failed to load, and swaps it in once it can be loaded", async () => {
    watch();
    // Imports a sibling file that is not there yet: a layer still being written.
    const dir = join(layer, `adapter-${ID}@1.1.0`);
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: `@pontix/adapter-${ID}`, version: "1.1.0", type: "module" }));
    writeFileSync(join(dir, "dist", "index.js"), `import "./late.js";\n${source("layer-1.1.0")}`);
    writeFileSync(join(layer, "active.json"), JSON.stringify({ [ID]: "1.1.0" }));

    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect(replaced).toEqual([]);

    // active.json does not change from here on; only the retry can find it.
    writeFileSync(join(dir, "dist", "late.js"), "export {};\n");
    await vi.waitFor(() => expect(replaced).toEqual([{ id: ID, tag: "layer-1.1.0" }]), { timeout: 3_000 });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("keeps the running adapter when the runtime refuses the swap, and does not retry it on a timer", async () => {
    refuse = new Error("refused");
    watch();
    activate("1.1.0");

    await vi.waitFor(() => expect(attempts.length).toBe(1), { timeout: 3_000 });
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect(attempts.every((tag) => tag === "layer-1.1.0")).toBe(true);
    expect(replaced).toEqual([]);
    expect(String(warn.mock.calls[0]?.[0])).toBe(
      `loaded ${ID} (module layer version 1.1.0) but could not switch to it; still running the image's copy`,
    );
    expect(JSON.stringify(warn.mock.calls[0]?.[1])).toMatch(/refused/);

    // Each attempt would take the serving version down and back up: a refused
    // switch waits for the operator to change active.json, however long.
    await sleep(400);
    expect(attempts.length).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("tries a refused version again only when active.json is rewritten", async () => {
    refuse = new Error("refused");
    watch();
    activate("1.1.0");
    await vi.waitFor(() => expect(attempts.length).toBe(1));

    refuse = undefined;
    await sleep(200);
    expect(replaced).toEqual([]);
    activate("1.1.0");
    await vi.waitFor(() => expect(replaced).toEqual([{ id: ID, tag: "layer-1.1.0" }]), { timeout: 3_000 });
  });

  it("recovers on the next active.json change right away, whatever the backoff has reached", async () => {
    refuse = new Error("refused");
    watch();
    activate("1.1.0");
    await vi.waitFor(() => expect(attempts.length).toBe(1), { timeout: 3_000 });

    refuse = undefined;
    activate("1.2.0");
    await vi.waitFor(() => expect(replaced.map((r) => r.tag)).toEqual(["layer-1.2.0"]), { timeout: 500 });
  });

  it("swaps back to the image's copy on rollback", async () => {
    activate("1.1.0");
    watch();
    // Started on the layer's version: nothing to do until it changes.
    rollback();
    await vi.waitFor(() => expect(replaced).toEqual([{ id: ID, tag: "baked" }]));
  });

  it("ignores ids the server does not have", async () => {
    watch(baseline(["other"]));
    activate("1.1.0");
    await sleep(80);
    expect(replaced).toEqual([]);
  });

  it("does nothing when the layer changes but this module's entry did not", async () => {
    watch();
    writeFileSync(join(layer, "active.json"), JSON.stringify({ unrelated: "9.9.9" }));
    await sleep(80);
    expect(replaced).toEqual([]);
    expect(attempts).toEqual([]);
  });

  it("starts no timer and swaps nothing when no layer is configured", async () => {
    const spy = vi.spyOn(globalThis, "setInterval");
    try {
      watch(baseline(), {});
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    activate("1.1.0");
    await sleep(60);
    expect(replaced).toEqual([]);
  });
});

/**
 * A connector the image does not bake in. The server has loaded only `watchfix`;
 * `addedfix` exists in the layer alone, and appears and disappears with
 * `active.json`.
 */
describe("a connector only the layer has", () => {
  const NEW = "addedfix";
  let added: Array<{ id: string; tag: string }>;
  let removed: string[];
  let failRemoves = 0;

  const install = (version: string, broken = false): void => {
    const dir = join(layer, `adapter-${NEW}@${version}`);
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: `@pontix/adapter-${NEW}`, version, type: "module" }));
    writeFileSync(
      join(dir, "dist", "index.js"),
      broken
        ? `throw new Error("boom while importing ${NEW}");\n`
        : `export default { id: ${JSON.stringify(NEW)}, tag: ${JSON.stringify(`new-${version}`)}, tools: [], createSession: async () => ({}) };\n`,
    );
    writeFileSync(join(layer, "active.json"), JSON.stringify({ [NEW]: version }) + " ".repeat(writes++));
  };

  function watchAdding(): void {
    stop = watchModuleLayer({
      loaded: baseline(),
      from: root,
      env,
      pollMs: 10,
      logger: { ...createLogger("error", "test"), warn } as ReturnType<typeof createLogger>,
      replaceModule: async (id, adapter: Adapter<AdapterSession>) => {
        replaced.push({ id, tag: (adapter as unknown as { tag: string }).tag });
      },
      addModule: async (id, adapter: Adapter<AdapterSession>) => {
        if (refuse !== undefined) throw refuse;
        added.push({ id, tag: (adapter as unknown as { tag: string }).tag });
      },
      removeModule: async (id) => {
        if (failRemoves > 0) {
          failRemoves -= 1;
          throw new Error("could not take it down");
        }
        removed.push(id);
      },
    });
  }

  beforeEach(() => {
    added = [];
    removed = [];
    failRemoves = 0;
  });

  it("is loaded and added once, without touching the module the server has", async () => {
    watchAdding();
    install("0.1.0");
    await vi.waitFor(() => expect(added).toEqual([{ id: NEW, tag: "new-0.1.0" }]));
    await sleep(80);
    expect(added).toHaveLength(1);
    expect(replaced).toEqual([]);
  });

  it("notices one installed before the watcher started", async () => {
    install("0.1.0");
    watchAdding();
    await vi.waitFor(() => expect(added).toEqual([{ id: NEW, tag: "new-0.1.0" }]));
  });

  it("swaps a newer version of it in with replaceModule, as for a baked one", async () => {
    watchAdding();
    install("0.1.0");
    await vi.waitFor(() => expect(added).toHaveLength(1));
    install("0.2.0");
    await vi.waitFor(() => expect(replaced).toEqual([{ id: NEW, tag: "new-0.2.0" }]));
    expect(added).toHaveLength(1);
  });

  it("is removed when active.json drops it", async () => {
    watchAdding();
    install("0.1.0");
    await vi.waitFor(() => expect(added).toHaveLength(1));
    rollback();
    await vi.waitFor(() => expect(removed).toEqual([NEW]));
    await sleep(80);
    expect(removed).toEqual([NEW]);
    expect(replaced).toEqual([]);
  });

  it("retries a failed removal on its own, so an uninstalled connector does not keep serving", async () => {
    watchAdding();
    install("0.1.0");
    await vi.waitFor(() => expect(added).toHaveLength(1));
    failRemoves = 2;
    rollback();
    await vi.waitFor(() => expect(removed).toEqual([NEW]), { timeout: 3000 });
  });

  it("refuses a module whose id is not the one the layer named", async () => {
    const dir = join(layer, "adapter-liarfix@0.1.0");
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@pontix/adapter-liarfix", version: "0.1.0", type: "module" }));
    writeFileSync(join(dir, "dist", "index.js"), `export default { id: "other", tools: [], createSession: async () => ({}) };\n`);
    writeFileSync(join(layer, "active.json"), JSON.stringify({ liarfix: "0.1.0" }));
    watchAdding();
    await sleep(150);
    expect(added).toEqual([]);
  });

  it("is not removed while active.json cannot be read", async () => {
    watchAdding();
    install("0.1.0");
    await vi.waitFor(() => expect(added).toHaveLength(1));
    writeFileSync(join(layer, "active.json"), "{ half written");
    await sleep(100);
    expect(removed).toEqual([]);
  });

  it("is added again after it was removed", async () => {
    watchAdding();
    install("0.1.0");
    await vi.waitFor(() => expect(added).toHaveLength(1));
    rollback();
    await vi.waitFor(() => expect(removed).toHaveLength(1));
    install("0.1.0");
    await vi.waitFor(() => expect(added).toHaveLength(2));
  });

  it("does not remove a connector the image has when active.json drops its layer copy", async () => {
    watchAdding();
    activate("1.1.0");
    await vi.waitFor(() => expect(replaced).toHaveLength(1));
    rollback();
    await vi.waitFor(() => expect(replaced.map((r) => r.tag)).toEqual(["layer-1.1.0", "baked"]));
    expect(removed).toEqual([]);
  });

  it("says once that it could not load it, and adds nothing", async () => {
    watchAdding();
    install("0.1.0", true);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    await sleep(100);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(added).toEqual([]);
    expect(String(warn.mock.calls[0]?.[0])).toBe(`could not load module ${NEW} from the module layer`);
  });

  it("does not retry on a timer when the runtime refuses it, only when active.json is rewritten", async () => {
    refuse = new Error("refused");
    watchAdding();
    install("0.1.0");
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    refuse = undefined;
    await sleep(200);
    expect(added).toEqual([]);
    install("0.1.0");
    await vi.waitFor(() => expect(added).toHaveLength(1), { timeout: 3_000 });
  });

  it("adds nothing when the watcher was not given addModule", async () => {
    watch();
    install("0.1.0");
    await sleep(100);
    expect(added).toEqual([]);
    expect(attempts).toEqual([]);
  });
});
