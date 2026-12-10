import { NO_VERSION_MESSAGE, type VersionChoice } from "./compatible-version.js";
import { ID, inspectConfig, readConfig } from "./config.js";
import { LayerRefusal, type ModuleLayer } from "./module-layer.js";
import { listModules, type AccountStore, type Sources } from "./modules.js";

/**
 * Installs, at start, the connectors the panel config enables but nothing holds.
 *
 * Why it lives in the panel process: the panel owns the config (`panel.json`)
 * and the `ModuleLayer` installer with all its checks (signer, provenance,
 * checksum, pinned libraries). `pontix serve` stays free of the network: it
 * picks an installed connector up live through the layer watcher, and until
 * then it serves what it has. The reconciler runs after the panel is already
 * listening, never in front of it.
 *
 * What it does and does not do:
 * - it looks only at ids enabled in the config, and only installs the ones the
 *   CLI does not list (neither a checkout's nor active in the layer);
 * - it installs the newest official release whose `@pontix/core` peer range fits the image, through the same
 *   installer the Install button uses, and never enables anything;
 * - one connector failing never stops the others, and each failure is kept per
 *   connector so the panel can show it as that connector's problem;
 * - with module updates off it installs nothing and says the connector needs
 *   to be installed.
 *
 * Retry policy (bounded): at most {@link MAX_ATTEMPTS} attempts per connector
 * per start, the first at once and then after 1, 2, 4, 8 and 16 minutes. Only
 * failures that can pass (`network`, `io`, `verifier_unavailable`, an unreachable registry) are
 * retried; a refusal (signature, provenance, checksum, pinned libraries) is
 * final until the next start, because trying again cannot change the answer.
 * Each round re-reads the config, so a connector disabled or installed in the
 * meantime is dropped instead of installed.
 */

/** The first attempt plus five retries. */
export const MAX_ATTEMPTS = 6;
/** Wait after the n-th failed attempt: 1, 2, 4, 8 and 16 minutes. */
export const RETRY_DELAYS_MS: readonly number[] = [60_000, 120_000, 240_000, 480_000, 960_000];

export type StartupInstallState =
  /** What is installed could not be learned (`pontix inspect` failed), so nothing could be checked. `id` is empty. */
  | "unchecked"
  /** An attempt is running now. */
  | "installing"
  /** The last attempt failed in a way that can pass; the next one is scheduled. */
  | "waiting"
  /** Refused, or out of attempts: nothing more happens until the next start. */
  | "failed"
  /** Not attempted, because installing in place is off: turn it on, or install the connector yourself. */
  | "needs_install";

/** What the panel shows for one enabled connector it could not find. Never holds anything but the id and a message. */
export interface StartupInstallStatus {
  readonly id: string;
  readonly state: StartupInstallState;
  /**
   * A refusal code (`network`, ...), `registry` when the registry gave no release, `inspect` for
   * `unchecked`, and for `needs_install` which switch is responsible: `module_updates_off` or `registry_off`.
   */
  readonly code?: string;
  readonly message: string;
  /** Attempts made so far. */
  readonly attempts: number;
  /** ISO time of the next attempt, for `waiting`. */
  readonly nextAttemptAt?: string;
  /** For `unchecked`: whether another look is still scheduled. False once the retries ran out. */
  readonly retrying?: boolean;
}

export interface StartupInstallerOptions {
  readonly configPath: string;
  /** The ids the CLI lists as installed, baked or from the layer. A rejection counts as "could not tell". */
  readonly installedIds: () => Promise<ReadonlySet<string>>;
  /** The layer to install into; undefined when installing in place is off. */
  readonly layer?: Pick<ModuleLayer, "install">;
  /** The version to install for an official id (the newest that fits the image's core), or why there is none. Absent: the registry may not be asked. */
  readonly latest?: (id: string) => Promise<VersionChoice>;
  readonly log?: (line: string) => void;
  readonly now?: () => number;
  readonly retryDelaysMs?: readonly number[];
  readonly maxAttempts?: number;
}

interface Entry {
  attempts: number;
  state: StartupInstallState;
  code?: string;
  message: string;
  /** Epoch ms; absent once nothing more will be tried. */
  nextAt?: number;
}

/** While something is reported that no retry will clear, the installed set is re-read this often, so a hand install or an uninstall is noticed. */
const REFRESH_MS = 5 * 60_000;
/** `verifier_unavailable` is the signing trust root not being reachable: the network again. */
const TRANSIENT = new Set(["network", "install_timeout", "io", "verifier_unavailable"]);

export class StartupInstaller {
  readonly #options: StartupInstallerOptions;
  readonly #log: (line: string) => void;
  readonly #now: () => number;
  readonly #delays: readonly number[];
  readonly #max: number;
  readonly #entries = new Map<string, Entry>();
  readonly #ignored = new Set<string>();
  #listFailures = 0;
  #listError = "";
  #timer: ReturnType<typeof setTimeout> | undefined;
  #stopped = false;
  #running: Promise<void> | undefined;
  #configNoted = false;

  constructor(options: StartupInstallerOptions) {
    this.#options = options;
    this.#log = options.log ?? ((line) => process.stderr.write(`${line}\n`));
    this.#now = options.now ?? Date.now;
    this.#delays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
    this.#max = options.maxAttempts ?? MAX_ATTEMPTS;
  }

  /** Runs the first pass without waiting for it, then keeps retrying on the backoff. Never rejects. */
  start(): void {
    void this.#loop();
  }

  /** Stops scheduling further rounds; one already running finishes. */
  stop(): void {
    this.#stopped = true;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** What is wrong right now, per connector. Empty once everything enabled is present. */
  status(): readonly StartupInstallStatus[] {
    // Against the config as it is now, so a connector disabled since is not reported.
    // An unreadable config says nothing about what is wanted: report every entry rather than hide them all.
    const wanted = inspectConfig(this.#options.configPath).state === "unreadable" ? undefined : new Set(this.#enabledIds(false));
    const entries = [...this.#entries.entries()]
      .filter(([id]) => wanted === undefined || wanted.has(id))
      .map(([id, entry]): StartupInstallStatus => ({
        id,
        state: entry.state,
        ...(entry.code === undefined ? {} : { code: entry.code }),
        message: entry.message,
        attempts: entry.attempts,
        ...(entry.state === "waiting" && entry.nextAt !== undefined ? { nextAttemptAt: new Date(entry.nextAt).toISOString() } : {}),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    if (this.#listFailures === 0) return entries;
    return [
      {
        id: "",
        state: "unchecked",
        code: "inspect",
        message: `Could not tell which connectors are installed: ${this.#listError}`,
        attempts: this.#listFailures,
        retrying: this.#listFailures < this.#max,
      },
      ...entries,
    ];
  }

  /** One pass over what is due. Passes never overlap. */
  run(): Promise<void> {
    this.#running ??= this.#pass().finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async #loop(): Promise<void> {
    if (this.#stopped) return;
    await this.run();
    if (this.#stopped) return;
    const due = [...this.#entries.values()].flatMap((entry) => (entry.nextAt === undefined ? [] : [entry.nextAt]));
    if (this.#listFailures > 0 && this.#listFailures < this.#max) due.push(this.#now() + this.#delayAfter(this.#listFailures));
    // Entries nothing will retry still get a look now and then: they may have been fixed by hand.
    if (due.length === 0 && this.#entries.size > 0) due.push(this.#now() + REFRESH_MS);
    if (due.length === 0) return;
    const wait = Math.max(0, Math.min(...due) - this.#now());
    this.#timer = setTimeout(() => void this.#loop(), wait);
    this.#timer.unref();
  }

  #delayAfter(failures: number): number {
    return this.#delays[Math.min(failures, this.#delays.length) - 1] ?? 60_000;
  }

  async #pass(): Promise<void> {
    const wanted = this.#enabledIds();
    let installed: ReadonlySet<string>;
    try {
      installed = await this.#options.installedIds();
      this.#listFailures = 0;
    } catch (error) {
      this.#listFailures += 1;
      this.#listError = describe(error);
      this.#log(`pontix-panel: start-up install: could not tell which connectors are installed: ${describe(error)}`);
      return;
    }

    // Whatever is no longer wanted or is present now is not a problem any more.
    for (const id of [...this.#entries.keys()]) {
      if (!wanted.includes(id) || installed.has(id)) this.#entries.delete(id);
    }
    const missing = wanted.filter((id) => !installed.has(id));

    for (const id of missing) {
      const entry = this.#entries.get(id);
      if (entry !== undefined && (entry.nextAt === undefined || entry.nextAt > this.#now())) continue;
      if (this.#stopped) return;
      await this.#attempt(id, entry);
    }
  }

  /** Enabled ids that are plain ids. Anything else in the file is ignored and said once. */
  #enabledIds(noisy = true): string[] {
    const read = inspectConfig(this.#options.configPath);
    if (read.state === "unreadable") {
      if (noisy && !this.#configNoted) this.#log("pontix-panel: start-up install: the panel config cannot be read; nothing is installed.");
      if (noisy) this.#configNoted = true;
      return [];
    }
    const raw = Array.isArray(read.document["enabled"]) ? (read.document["enabled"] as unknown[]) : [];
    const ids: string[] = [];
    for (const value of raw) {
      if (typeof value === "string" && ID.test(value)) {
        if (!ids.includes(value)) ids.push(value);
        continue;
      }
      const shown = typeof value === "string" ? JSON.stringify(value.slice(0, 60)) : typeof value;
      if (noisy && !this.#ignored.has(shown)) {
        this.#ignored.add(shown);
        this.#log(`pontix-panel: start-up install: ignoring ${shown} in the panel config: it is not a connector id.`);
      }
    }
    return ids;
  }

  async #attempt(id: string, previous: Entry | undefined): Promise<void> {
    const { layer, latest } = this.#options;
    if (layer === undefined || latest === undefined) {
      const off = layer === undefined;
      const code = off ? "module_updates_off" : "registry_off";
      const message = off
        ? "This connector is enabled but not installed, and installing in place is off (PONTIX_PANEL_MODULE_UPDATES=false): turn it on to install this connector."
        : "This connector is enabled but not installed, and registry requests are off (PONTIX_PANEL_UPDATE_CHECK=off): turn them on to install this connector.";
      if (previous === undefined) this.#log(`pontix-panel: start-up install ${id}: not installed, and ${off ? "module updates are off" : "registry requests are off"}; nothing done.`);
      this.#entries.set(id, { attempts: 0, state: "needs_install", code, message });
      return;
    }

    const attempts = (previous?.attempts ?? 0) + 1;
    this.#entries.set(id, { attempts, state: "installing", message: "Installing from npm.", ...(previous?.code === undefined ? {} : { code: previous.code }) });
    let outcome: { ok: true; version: string } | { ok: false; code: string; message: string; retry: boolean };
    try {
      const choice = await latest(id);
      if (!choice.ok) {
        // An unreachable registry can recover, so it is retried; no fitting
        // version and an unreadable core are the same on every attempt.
        outcome =
          choice.reason === "registry_unavailable"
            ? { ok: false, code: "registry", message: "The registry did not give a release of this connector; it may be unreachable.", retry: true }
            : { ok: false, code: choice.reason, message: NO_VERSION_MESSAGE[choice.reason], retry: false };
      } else {
        await layer.install({ id, version: choice.version });
        outcome = { ok: true, version: choice.version };
      }
    } catch (error) {
      if (error instanceof LayerRefusal) {
        outcome = { ok: false, code: error.code, message: error.message, retry: TRANSIENT.has(error.code) };
      } else {
        this.#log(`pontix-panel: start-up install ${id}: unexpected failure: ${describe(error)}`);
        outcome = { ok: false, code: "unexpected", message: "The install failed unexpectedly; see the panel log.", retry: true };
      }
    }

    if (outcome.ok) {
      this.#entries.delete(id);
      this.#log(`pontix-panel: start-up install ${id} ${outcome.version}: ok (module layer)`);
      return;
    }
    const retry = outcome.retry && attempts < this.#max;
    this.#log(
      `pontix-panel: start-up install ${id}: ${retry ? "failed" : "gave up"} (${outcome.code}) after ${attempts} attempt${attempts === 1 ? "" : "s"}${retry ? "; will retry" : "; will try again at the next start"}`,
    );
    this.#entries.set(id, {
      attempts,
      state: retry ? "waiting" : "failed",
      code: outcome.code,
      message: outcome.message,
      ...(retry ? { nextAt: this.#now() + this.#delayAfter(attempts) } : {}),
    });
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** The ids `pontix inspect` lists: what the image and the module layer actually hold. */
export function installedFromCli(configPath: string, sources: Sources, store?: AccountStore): () => Promise<ReadonlySet<string>> {
  return async () => new Set((await listModules(readConfig(configPath), sources, store)).map((module) => module.id));
}
