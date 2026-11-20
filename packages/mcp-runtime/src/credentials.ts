import {
  SecretStore,
  createLogger,
  resolveCredentials,
  type Adapter,
  type AdapterSession,
  type CredentialSource,
  type ResolvedCredentials,
} from "@pontix/core";
import type { ServeOptions } from "./options.js";

/** Declared names never contain it, so a prefix match cannot reach another field. */
const ACCOUNT_SEPARATOR = "__";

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
      if (other !== undefined && name.startsWith(`${field.env}${ACCOUNT_SEPARATOR}`)) mine[name] = other;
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

/** Removes every declared credential variable, and every account's, so only the resolved copies remain. */
export function scrubDeclaredCredentials(
  adapters: readonly Adapter<AdapterSession>[],
  env: NodeJS.ProcessEnv,
): void {
  for (const adapter of adapters) {
    for (const field of adapter.credentials.fields) {
      delete env[field.env];
      for (const name of Object.keys(env)) {
        if (name.startsWith(`${field.env}${ACCOUNT_SEPARATOR}`)) delete env[name];
      }
    }
  }
}

/** A warning worth saying before any module starts. See `startModules`. */
export function reportStoreProblem(problem: string, logLevel: ServeOptions["logLevel"]): void {
  createLogger(logLevel ?? "info", "pontix").warn("credential store unavailable", { problem });
}
