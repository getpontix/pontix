import {
  SecretStore,
  createLogger,
  resolveCredentials,
  type Adapter,
  type AdapterSession,
  type CredentialSource,
  type ResolvedCredentials,
} from "@conduit/core";
import type { ServeOptions } from "./options.js";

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
}

/** Resolves one module's declared fields, keeping its failure to itself. */
export function resolve(
  adapter: Adapter<AdapterSession>,
  env: NodeJS.ProcessEnv,
  store: CredentialSource | undefined,
): Resolved {
  try {
    return {
      adapter,
      credentials: resolveCredentials(adapter.credentials, env, adapter.id, store),
    };
  } catch (error) {
    return { adapter, error };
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
          `The credential store at ${options.secretsPath} exists but CONDUIT_SECRET_KEY does not open it. ` +
          "Stored credentials are unavailable; the environment is being used instead.",
      };
    }
    return { source: store };
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
}

/** Removes every declared credential variable, so only the resolved copies remain. */
export function scrubDeclaredCredentials(
  adapters: readonly Adapter<AdapterSession>[],
  env: NodeJS.ProcessEnv,
): void {
  for (const adapter of adapters) {
    for (const field of adapter.credentials.fields) delete env[field.env];
  }
}

/** A warning worth saying before any module starts. See `startModules`. */
export function reportStoreProblem(problem: string, logLevel: ServeOptions["logLevel"]): void {
  createLogger(logLevel ?? "info", "conduit").warn("credential store unavailable", { problem });
}
