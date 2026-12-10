import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Adapter, AdapterSession, createLogger } from "@pontix/core";
import { layerIds, loadAdapterEntry, moduleLayerDir, resolveAdapterEntry, type AdapterEntry } from "./registry.js";

/** Same cadence as the panel's file and the credential store. */
const POLL_MS = 2_000;
/** The longest a failed id waits before it is tried again. */
const MAX_RETRY_MS = 5 * 60_000;

/**
 * Following the module layer while the server runs.
 *
 * The installer rewrites `active.json` by rename, so, like `watchEnabled`, this
 * polls a stamp instead of using `fs.watch`. A module is considered when the
 * stamp changes, on the first poll, and while it is pending: each module the
 * server has is resolved again, and one whose entrypoint is not the one the
 * server loaded is imported afresh and handed to `replaceModule`. Activating a
 * version and rolling it back are the same event: a removed entry resolves to
 * the image's copy, and that is swapped in.
 *
 * The baseline is what the server actually imported (`loaded`), not a
 * resolution made when the watcher starts, and the first poll compares against
 * it: an activation that landed between loading the adapters and starting the
 * watcher is not missed, however long starting the modules took.
 *
 * A version that fails to load, or that the runtime refuses, never takes the
 * running one down. It stays pending and is tried again with a growing wait
 * (the poll interval, doubling up to five minutes) until it works, the entry
 * resolves to something else, or `active.json` changes, which starts it over at
 * once. A half-written layer directory therefore heals by itself (a retried import
 * is made under a fresh URL, because Node never forgets a failed one). Each distinct
 * failure is logged once, not once per attempt. Only ids in `loaded` are
 * considered, so the layer can replace a module's code and, only when
 * `addModule` is given, add a connector the image does not bake in (and remove
 * one that only the layer had once `active.json` drops it).
 * With no layer configured nothing is polled at all.
 */
export function watchModuleLayer(args: {
  /** What the server imported, per module id; the only ids that can be swapped. */
  readonly loaded: ReadonlyMap<string, AdapterEntry>;
  readonly replaceModule: (id: string, adapter: Adapter<AdapterSession>) => Promise<void>;
  /**
   * Adds a connector the layer holds and the server did not load: one the image
   * does not bake in. Without it only ids in `loaded` are considered, as before.
   */
  readonly addModule?: (id: string, adapter: Adapter<AdapterSession>) => Promise<void>;
  /**
   * Takes out a connector that exists only in the layer once `active.json` no
   * longer names it. Without it such a connector keeps serving until a restart.
   */
  readonly removeModule?: (id: string) => Promise<void>;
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

  const pollMs = args.pollMs ?? POLL_MS;
  const path = join(layerDir, "active.json");
  // Unset until the first poll, which therefore always looks.
  let seen: string | undefined;
  let running = false;

  /** What each module is running from: the entry last loaded for it. */
  const loaded = new Map(args.loaded);
  /** Ids whose wanted entry could not be switched to, and when to try again. */
  const pending = new Map<string, { failures: number; retryAt: number; loadFailures: number }>();
  /** The last failure logged per id, so a repeat is not logged again. */
  const reported = new Map<string, string>();

  function resolveEntry(id: string): AdapterEntry | undefined {
    try {
      return resolveAdapterEntry(id, from, env);
    } catch {
      return undefined;
    }
  }

  function fail(id: string, kind: string, message: string, fields: Record<string, string>): void {
    const state = pending.get(id) ?? { failures: 0, retryAt: 0, loadFailures: 0 };
    state.failures += 1;
    state.loadFailures = kind.startsWith("load:") ? state.loadFailures + 1 : 0;
    // A refused switch is not retried on a timer: each attempt takes the serving
    // version down and logs in twice, so only a new active.json tries again.
    // An import or resolution failure costs the running module nothing, so it is.
    state.retryAt = kind.startsWith("switch:")
      ? Infinity
      : Date.now() + Math.min(pollMs * 2 ** (state.failures - 1), MAX_RETRY_MS);
    pending.set(id, state);
    if (reported.get(id) === kind) return;
    reported.set(id, kind);
    args.logger.warn(message, { module: id, ...fields });
  }

  /** A connector the layer names that the server has not loaded, and still names. */
  const stillWanted = (id: string): boolean => (layerIds(env) ?? [id]).includes(id);

  const check = async (ids: readonly string[]): Promise<void> => {
    for (const id of ids) {
      const current = loaded.get(id);

      if (current === undefined) {
        // Not loaded: only the layer can have put it here. Uninstalled again
        // before it was ever loaded is nothing to do and nothing to report.
        if (args.addModule === undefined || !stillWanted(id)) {
          pending.delete(id);
          reported.delete(id);
          continue;
        }
        if (resolveEntry(id) === undefined) {
          fail(id, "unresolvable", `could not resolve module ${id} from the module layer`, {});
          continue;
        }
        let adapter: Adapter<AdapterSession>;
        let imported: AdapterEntry;
        try {
          ({ adapter, entry: imported } = await loadAdapterEntry(id, from, env, pending.get(id)?.loadFailures ?? 0));
        } catch (error) {
          const problem = error instanceof Error ? error.message : String(error);
          fail(id, `load:${errorClass(error)}:${problem}`, `could not load module ${id} from the module layer`, { problem });
          continue;
        }
        try {
          await args.addModule(id, adapter);
        } catch (error) {
          const problem = error instanceof Error ? error.message : String(error);
          fail(id, `switch:${errorClass(error)}:${problem}`, `loaded ${id} (${label(imported)}) but could not add it`, { problem });
          continue;
        }
        loaded.set(id, imported);
        pending.delete(id);
        reported.delete(id);
        args.logger.info("module added", { module: id });
        continue;
      }

      // A connector that only the layer had, and the layer has dropped: gone.
      // An unreadable `active.json` says nothing, so nothing is removed on it.
      if (current.layerOnly === true && args.removeModule !== undefined && !(layerIds(env) ?? [id]).includes(id)) {
        try {
          await args.removeModule(id);
        } catch (error) {
          const problem = error instanceof Error ? error.message : String(error);
          fail(id, `switch:remove:${errorClass(error)}:${problem}`, `could not remove module ${id}; still running ${label(current)}`, { problem });
          continue;
        }
        loaded.delete(id);
        pending.delete(id);
        reported.delete(id);
        args.logger.info("module removed", { module: id });
        continue;
      }

      const wanted = resolveEntry(id);
      if (wanted === undefined) {
        // Cannot be resolved right now: not a reason to touch what is running,
        // but a reason to look again.
        fail(id, "unresolvable", `could not resolve module ${id} from the module layer; still running ${label(current)}`, {});
        continue;
      }
      if (wanted.path === current?.path) {
        pending.delete(id);
        reported.delete(id);
        continue;
      }

      let adapter: Adapter<AdapterSession>;
      let imported: AdapterEntry;
      try {
        ({ adapter, entry: imported } = await loadAdapterEntry(id, from, env, pending.get(id)?.loadFailures ?? 0));
      } catch (error) {
        const problem = error instanceof Error ? error.message : String(error);
        fail(id, `load:${wanted.path}:${errorClass(error)}:${problem}`, `could not load ${label(wanted)} of ${id}; still running ${label(current)}`, { problem });
        continue;
      }
      try {
        await args.replaceModule(id, adapter);
      } catch (error) {
        const problem = error instanceof Error ? error.message : String(error);
        fail(
          id,
          `switch:${imported.path}:${errorClass(error)}:${problem}`,
          `loaded ${id} (${label(imported)}) but could not switch to it; still running ${label(current)}`,
          { problem },
        );
        continue;
      }
      loaded.set(id, imported);
      pending.delete(id);
      reported.delete(id);
      args.logger.info("module replaced", { module: id });
    }
  };

  const timer = setInterval(() => {
    if (running) return;
    const now = stamp(path);
    const changed = now !== seen;
    seen = now;
    // A change starts every wait over; what failed to load stays remembered,
    // since the import cache does too.
    if (changed) for (const state of pending.values()) Object.assign(state, { failures: 0, retryAt: 0 });
    const retryDue = (id: string): boolean => (pending.get(id)?.retryAt ?? Infinity) <= Date.now();
    const due = new Set([...loaded.keys()].filter((id) => changed || retryDue(id)));
    // What the layer names and the server has not loaded: looked for when the
    // file changed, and again for the ones that failed to load.
    if (args.addModule !== undefined) {
      if (changed) for (const id of layerIds(env) ?? []) if (!loaded.has(id)) due.add(id);
      for (const id of pending.keys()) if (!loaded.has(id) && retryDue(id)) due.add(id);
    }
    if (due.size === 0) return;
    running = true;
    void check([...due]).finally(() => {
      running = false;
    });
  }, pollMs);
  timer.unref();

  return () => clearInterval(timer);
}

/** How an entry reads in a log line. */
function label(entry: AdapterEntry | undefined): string {
  if (entry?.source === "layer") return `module layer version ${entry.version ?? "?"}`;
  return "the image's copy";
}

function errorClass(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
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
