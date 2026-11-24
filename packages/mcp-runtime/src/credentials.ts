import {
  SecretStore,
  accountEnvSuffix,
  createLogger,
  resolveCredentials,
  type Adapter,
  type AdapterSession,
  type CredentialSource,
  type ResolvedCredentials,
} from "@pontix/core";
import type { ServeOptions } from "./options.js";
import type { CredentialWriter } from "./persist.js";

/**
 * Getting every module's credentials, then making sure nothing else can.
 *
 * One process means one `process.env`, where `resolveCredentials` is a
 * convention an adapter could simply ignore. These three functions run before
 * any adapter code does, and after them no module can read any credential from
 * the environment — not another module's, and not its own.
 */
export interface Resolved {
  readonly adapter: Adapter<AdapterSession>;
  readonly credentials?: ResolvedCredentials;
  readonly error?: unknown;
  /**
   * This module's declared variables, as the environment had them **before**
   * the scrub.
   *
   * `scrubDeclaredCredentials` deletes them so no module can read another's,
   * which also means a later reload would find nothing there. Written down at
   * resolution time, which is the only moment both are true: the values still
   * exist, and only this module's are being looked at.
   */
  readonly env: NodeJS.ProcessEnv;
  /** Kept so a reload can re-read it; the store caches its file when opened. */
  readonly store?: CredentialSource;
}

/** Resolves one module's declared fields, keeping its failure to itself. */
export function resolve(
  adapter: Adapter<AdapterSession>,
  env: NodeJS.ProcessEnv,
  store: CredentialSource | undefined,
): Resolved {
  const mine: NodeJS.ProcessEnv = {};
  for (const field of adapter.credentials.fields) {
    const value = env[field.env];
    if (value !== undefined) mine[field.env] = value;
    // Other accounts of this module (`FIELD__WORK`) are this module's too, and
    // are just as gone after the scrub.
    for (const [name, other] of Object.entries(env)) {
      if (other !== undefined && accountEnvSuffix(field.env, name) !== undefined) mine[name] = other;
    }
  }
  const kept = { env: mine, ...(store === undefined ? {} : { store }) };

  try {
    return {
      adapter,
      credentials: resolveCredentials(adapter.credentials, env, adapter.id, store),
      ...kept,
    };
  } catch (error) {
    return { adapter, error, ...kept };
  }
}

/**
 * Opens the credential store, or explains once why it could not.
 *
 * Never throws. A store that will not open must leave the environment working
 * as the only source rather than stopping a server that may not need the store
 * at all — but it says so plainly, because "missing credentials" on every
 * module would send somebody to check passwords that are perfectly fine.
 */
export function openStore(options: ServeOptions): { source?: CredentialSource; problem?: string } {
  if (options.secretsPath === undefined) return {};
  if (!SecretStore.exists(options.secretsPath)) return {};

  try {
    const store = SecretStore.open(options.secretsPath, options.secretKey);
    if (!store.readable()) {
      return {
        problem:
          `The credential store at ${options.secretsPath} exists but PONTIX_SECRET_KEY does not open it. ` +
          "Stored credentials are unavailable; the environment is being used instead.",
      };
    }
    return { source: store };
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The store as something an adapter's write-back can use, or `undefined` when
 * there is none to write to.
 *
 * Opened at each write, not held: the file is read under the store's lock
 * anyway, the panel and the CLI write it too, and a server that started with
 * environment variables only may have a store by the time one is needed — or
 * lose its key. A store that does not exist or does not open is "no store",
 * never an error: refusing a write-back is the caller's warning to give.
 */
export function storeWriter(options: Pick<ServeOptions, "secretsPath" | "secretKey">): () => CredentialWriter | undefined {
  return () => {
    const { secretsPath } = options;
    if (secretsPath === undefined || !SecretStore.exists(secretsPath)) return undefined;
    try {
      const store = SecretStore.open(secretsPath, options.secretKey);
      return store.readable() ? store : undefined;
    } catch {
      return undefined;
    }
  };
}

/** Removes every declared credential variable, and every account's, so only the resolved copies remain. */
export function scrubDeclaredCredentials(
  adapters: readonly Adapter<AdapterSession>[],
  env: NodeJS.ProcessEnv,
): void {
  for (const adapter of adapters) {
    for (const field of adapter.credentials.fields) {
      delete env[field.env];
      for (const name of Object.keys(env)) {
        if (accountEnvSuffix(field.env, name) !== undefined) delete env[name];
      }
    }
  }
}

/** A warning worth saying before any module starts. See `startModules`. */
export function reportStoreProblem(problem: string, logLevel: ServeOptions["logLevel"]): void {
  createLogger(logLevel ?? "info", "pontix").warn("credential store unavailable", { problem });
}
