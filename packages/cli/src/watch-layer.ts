import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Adapter, AdapterSession, createLogger } from "@pontix/core";
import { loadAdapter, moduleLayerDir, resolveAdapterEntry } from "./registry.js";

/** Same cadence as the panel's file and the credential store. */
const POLL_MS = 2_000;

/**
 * Following the module layer while the server runs.
 *
 * The installer rewrites `active.json` by rename, so, like `watchEnabled`, this
 * polls a stamp instead of using `fs.watch`. When the stamp changes, each
 * module the server already has is resolved again; one whose entrypoint is not
 * the one that was last loaded is imported afresh and handed to
 * `replaceModule`. Activating a version and rolling it back are the same event:
 * a removed entry resolves to the image's copy, and that is swapped in.
 *
 * A version that fails to load, or that the runtime refuses, never takes the
 * running one down: it is logged and the old adapter keeps serving. Only ids in
 * `installed` are considered, so the layer can replace a module's code but never
 * add a module. With no layer configured nothing is polled at all.
 */
export function watchModuleLayer(args: {
  /** The modules the server loaded; the only ids that can be swapped. */
  readonly installed: readonly string[];
  readonly replaceModule: (id: string, adapter: Adapter<AdapterSession>) => Promise<void>;
  readonly logger: ReturnType<typeof createLogger>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Where the checkout scan starts; tests steer it, the CLI leaves it. */
  readonly from?: string;
  readonly pollMs?: number;
}): () => void {
  const env = args.env ?? process.env;
  const from = args.from ?? dirname(fileURLToPath(import.meta.url));
  const layerDir = moduleLayerDir(env);
  if (layerDir === undefined) return () => undefined;

  const path = join(layerDir, "active.json");
  let seen = stamp(path);
  let running = false;

  /** What each module is running from: the entrypoint last loaded for it. */
  const loaded = new Map<string, string>();
  for (const id of args.installed) {
    const entry = entryPath(id);
    if (entry !== undefined) loaded.set(id, entry);
  }

  function entryPath(id: string): string | undefined {
    try {
      return resolveAdapterEntry(id, from, env).path;
    } catch {
      return undefined;
    }
  }

  const swap = async (): Promise<void> => {
    for (const id of args.installed) {
      const wanted = entryPath(id);
      // An entry that cannot be resolved right now (a layer directory half
      // written) is not a reason to touch what is running.
      if (wanted === undefined || wanted === loaded.get(id)) continue;
      try {
        const adapter = await loadAdapter(id, from, env);
        await args.replaceModule(id, adapter);
        loaded.set(id, wanted);
        args.logger.info("module replaced", { module: id });
      } catch (error) {
        args.logger.warn("could not load the module layer's version; keeping the one that is running", {
          module: id,
          problem: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  const timer = setInterval(() => {
    const now = stamp(path);
    if (now === seen || running) return;
    seen = now;
    running = true;
    void swap().finally(() => {
      running = false;
    });
  }, args.pollMs ?? POLL_MS);
  timer.unref();

  return () => clearInterval(timer);
}

/** Mtime and size together, because a rewrite can land in the same millisecond. */
function stamp(path: string): string {
  try {
    const info = statSync(path);
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    return "absent";
  }
}
