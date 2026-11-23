import { statSync } from "node:fs";
import type { createLogger } from "@pontix/core";
import { openStore } from "./credentials.js";
import type { ServeOptions } from "./options.js";
import { primaryNameFor, type ModuleAccounts } from "./module-accounts.js";

/** Often enough to feel immediate, rare enough to be free. */
export const POLL_MS = 2_000;
/** The longest gap between tries of a reload that keeps failing. */
export const MAX_RETRY_MS = 5 * 60_000;
/**
 * How many times in a row a failing reload is tried without a file changing.
 * With the gaps above that is about ten minutes of trying; past it the account
 * keeps its working session and its status says why, until a file changes.
 */
export const MAX_RETRIES = 8;

/**
 * Watching the credential store, so a password changed in the panel is picked
 * up by a server that is already running.
 *
 * Polled rather than watched. `fs.watch` reports differently on every platform
 * and misses an atomic rename on some of them — which is exactly how the store
 * is written, so the one event that matters is the one least likely to arrive.
 * A `stat` every two seconds is boring and always right.
 *
 * The timer is unreferenced: a stdio server exits when its client closes the
 * transport, and a poll that kept the process alive would turn that into a
 * process nobody can get rid of.
 */
export function watchCredentials(
  /**
   * Read at every tick rather than copied: modules are switched on and off while
   * the server runs, and the ones to reload are the ones serving now.
   */
  modules: ReadonlyMap<string, ModuleAccounts>,
  options: ServeOptions,
  logger: ReturnType<typeof createLogger>,
  /** Told once a change has been applied, so published status can follow. */
  changed: () => void = () => undefined,
): () => void {
  // Two files matter: the store (credentials, and which accounts exist) and
  // `accounts.json` (what the primary account is called).
  const paths = [options.secretsPath, options.accountsPath].filter((path): path is string => path !== undefined);
  if (paths.length === 0) return () => undefined;

  const stamps = () => paths.map(stamp).join("|");
  let seen = stamps();
  let running = false;
  // A reload that failed is tried again without waiting for the files to
  // change, with growing gaps so a password that is simply wrong is not a login
  // every two seconds. A change in either file starts over.
  let retries = 0;
  let retryAt: number | undefined;

  const timer = setInterval(() => {
    const now = stamps();
    const changedFiles = now !== seen;
    const retryDue = retryAt !== undefined && Date.now() >= retryAt;
    if ((!changedFiles && !retryDue) || running) return;
    seen = now;
    if (changedFiles) retries = 0;
    retryAt = undefined;
    running = true;

    // Re-opened rather than reused: a `SecretStore` reads its file when it is
    // opened, so the instance the server started with still holds the old
    // passwords no matter how many times it is asked.
    const store = openStore(options);
    if (store.problem !== undefined) {
      logger.warn("credential store changed and could not be read", { problem: store.problem });
      running = false;
      return;
    }

    // Every account is reloaded, the ones that appeared are started and the
    // ones that disappeared are stopped: adding an account in the panel does
    // not need a restart any more than changing a password does.
    void Promise.allSettled(
      [...modules].map(([id, accounts]) => accounts.sync(store.source, primaryNameFor(id, options), true)),
    ).then((outcomes) => {
      running = false;
      if (outcomes.some((outcome) => outcome.status === "fulfilled" && outcome.value)) {
        retries += 1;
        if (retries <= MAX_RETRIES) retryAt = Date.now() + Math.min(POLL_MS * 2 ** retries, MAX_RETRY_MS);
      }
      changed();
    });
  }, POLL_MS);
  timer.unref();

  return () => clearInterval(timer);
}

/** Mtime and size together, because a rewrite can land in the same millisecond. */
function stamp(path: string): string {
  try {
    const info = statSync(path);
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    // Absent is a state like any other: deleting the store and putting it back
    // is a change worth reacting to.
    return "absent";
  }
}
