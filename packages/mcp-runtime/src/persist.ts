import {
  PontixError,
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

/** Where write-backs go, and who is told that one happened. */
export interface Persistence {
  /**
   * Asked for at every write rather than held: the store file may not exist
   * (an environment-only setup) or may not open, and then there is nowhere to
   * write and the answer is `undefined`.
   */
  readonly writer: () => CredentialWriter | undefined;
  /**
   * Told right after a successful write, so whoever tracks what each account
   * was started with can take it as that account's own change and not log in
   * again because of it.
   */
  readonly written: (field: string, value: string) => void;
}

/**
 * The `persistCredential` of one session's context. See `AdapterContext`.
 *
 * Built per connection, because "where did this value come from" is a fact
 * about the credentials that connection resolved: a field that had no stored
 * value but did resolve came from the environment.
 */
export function persistFor(
  adapter: Adapter<AdapterSession>,
  account: string | undefined,
  credentials: ResolvedCredentials,
  store: CredentialSource | undefined,
  logger: ReturnType<typeof createLogger>,
  persistence: Persistence | undefined,
): (field: string, value: string) => Promise<void> {
  const declared = new Set(adapter.credentials.fields.map((field) => field.name));
  // What this account holds now. `credentials` itself is frozen and stays as it
  // was resolved; this follows the writes made through the context.
  const current: Record<string, string> = { ...credentials };
  const fromEnv = new Set(
    Object.keys(credentials).filter(
      (field) => (account === undefined ? store?.get(adapter.id, field) : store?.get(adapter.id, field, account)) === undefined,
    ),
  );
  const who = { adapter: adapter.id, ...(account === undefined ? {} : { account }) };

  return async (field, value) => {
    if (!declared.has(field)) {
      throw new PontixError(
        "invalid_input",
        `persistCredential: "${field}" is not a credential ${adapter.id} declared. Declared: ${[...declared].join(", ")}.`,
      );
    }
    if (value === "") {
      throw new PontixError("invalid_input", `persistCredential: "${field}" cannot be saved empty.`);
    }
    if (current[field] === value) return;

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

    if (account === undefined) writer.set(adapter.id, field, value);
    else writer.set(adapter.id, field, value, account);
    current[field] = value;
    persistence?.written(field, value);
    logger.info("credential saved", { ...who, field });
  };
}
