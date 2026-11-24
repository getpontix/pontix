import {
  accountEnvName,
  assertPersistable,
  type Adapter,
  type AdapterSession,
  type CredentialSource,
  type ResolvedCredentials,
  type createLogger,
} from "@pontix/core";

/**
 * What the runtime may do to the credential store on an adapter's behalf.
 *
 * Deliberately not `SecretStore`: an adapter reaches this only through
 * `AdapterContext.persistCredential`, one declared field at a time, and the
 * runtime is the only holder of the handle.
 */
export interface CredentialWriter {
  /** `account` is absent for the primary account. */
  set(module: string, field: string, value: string, account?: string): void;
}

/** Where write-backs go, and whether the session asking is still entitled to. */
export interface Persistence {
  /**
   * Asked for at every write rather than held: the store file may not exist
   * (an environment-only setup) or may not open, and then there is nowhere to
   * write and the answer is `undefined`.
   */
  readonly writer: () => CredentialWriter | undefined;
  /**
   * Whether this account is still being served. False once the module is
   * switched off or the account was removed: such a session may be finishing a
   * call, but it must not write.
   */
  readonly alive: () => boolean;
}

/**
 * The `persistCredential` of one session's context, and what that session has
 * saved. See `AdapterContext` for the contract.
 *
 * Built per connection, so what it records belongs to that session alone:
 * `own` is read back by the runtime as part of what the live session holds, and
 * a write by any other session never lands in it.
 */
export function persistFor(
  adapter: Adapter<AdapterSession>,
  account: string | undefined,
  credentials: ResolvedCredentials,
  env: NodeJS.ProcessEnv,
  store: CredentialSource | undefined,
  logger: ReturnType<typeof createLogger>,
  persistence: Persistence | undefined,
): { persist: (field: string, value: string) => Promise<void>; own: Readonly<Record<string, string>> } {
  // What this account holds now. `credentials` itself is frozen and stays as it
  // was resolved; this follows the writes made through the context.
  const current: Record<string, string> = { ...credentials };
  const own: Record<string, string> = {};
  // Env-sourced means the store had nothing and the environment did: that is
  // the value that would be shadowed. A field with no value anywhere, or a
  // store that did not exist when this connected, is free to be written.
  const fromEnv = new Set(
    adapter.credentials.fields
      .filter((field) => {
        const stored = account === undefined ? store?.get(adapter.id, field.name) : store?.get(adapter.id, field.name, account);
        const value = env[account === undefined ? field.env : accountEnvName(field.env, account)];
        return stored === undefined && value !== undefined && value !== "";
      })
      .map((field) => field.name),
  );
  const who = { adapter: adapter.id, ...(account === undefined ? {} : { account }) };

  // `writer.set` is synchronous (the store's lock waits with `Atomics.wait`), so
  // a write blocks the event loop, and the login that triggered it, for at most
  // the store's `lockTimeoutMs`. Accepted: rotations are rare and the wait is
  // bounded.
  const persist = async (field: string, value: string): Promise<void> => {
    assertPersistable(adapter.id, adapter.credentials, field, value);
    if (current[field] === value) return;

    if (persistence?.alive() === false) {
      logger.warn("credential not saved: this session is no longer being served", { ...who, field });
      return;
    }
    if (fromEnv.has(field)) {
      // A stored value wins over the variable, so writing one would quietly
      // change which value applies the next time anything starts.
      logger.warn("credential not saved: its current value comes from the environment", { ...who, field });
      return;
    }
    const writer = persistence?.writer();
    if (writer === undefined) {
      logger.warn("credential not saved: there is no credential store to save it in", { ...who, field });
      return;
    }

    try {
      if (account === undefined) writer.set(adapter.id, field, value);
      else writer.set(adapter.id, field, value, account);
    } catch (error) {
      // A lock that timed out or a disk that refused: the rotation is lost for
      // the next start, which is bad, but failing the call that happened to
      // rotate it would also fail a request that otherwise worked.
      logger.warn("credential not saved: the store could not be written", {
        ...who,
        field,
        problem: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    current[field] = value;
    own[field] = value;
    logger.info("credential saved", { ...who, field });
  };
  return { persist, own };
}
