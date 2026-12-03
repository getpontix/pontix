import { accountEnvName, assertAccountName } from "./accounts.js";
import { PontixError } from "./errors.js";

export interface CredentialField {
  /** Key used in the resolved credential object. */
  readonly name: string;
  /** Environment variable that provides it, e.g. PONTIX_WALLAPOP_EMAIL. */
  readonly env: string;
  readonly description: string;
  readonly secret: boolean;
  readonly required: boolean;
  /**
   * `"login"` marks a value the connector's `interactiveLogin` stores: one it
   * produces (a session string, say) or one it asks for itself, with the help
   * that goes with it. A front end then shows it as set or unset without
   * offering an input, so each value is asked for in one place. Absent means a
   * person supplies it in the credential form. The environment file still wins
   * for any field, marked or not.
   */
  readonly setBy?: "login";
  /**
   * Read from the environment only, to point a connector at a local stub in
   * automated tests. A front end never lists, stores or asks for it: it would
   * decide which host the person's credentials are sent to. The variable keeps
   * working exactly as any other field's does.
   */
  readonly testOnly?: true;
}

export interface CredentialSpec {
  readonly fields: readonly CredentialField[];
}

export type ResolvedCredentials = Readonly<Record<string, string>>;

/**
 * Resolves credentials from the process environment only.
 *
 * Credentials are never read from the repository, never bundled with an
 * adapter, and never shared between adapters: each connector sees exactly the
 * fields it declared and nothing else.
 */
/**
 * Anything that can answer "what is this connector's password".
 *
 * An interface rather than the class, so `resolveCredentials` does not depend
 * on how a store is implemented — and so a test can hand it a plain object.
 */
export interface CredentialSource {
  /** `account` is absent for the primary account. */
  get(module: string, field: string, account?: string): string | undefined;
}

export function resolveCredentials(
  spec: CredentialSpec,
  env: NodeJS.ProcessEnv = process.env,
  adapterId?: string,
  /**
   * Consulted **before** the environment.
   *
   * That order is the whole compatibility story: a value typed into the panel
   * wins, and anything already set as a variable keeps working untouched. No
   * migration, and no day where both exist and nobody knows which applies.
   */
  store?: CredentialSource,
  /**
   * Another account of the same connector, or absent for the primary one. The
   * primary account reads exactly what it always did; a named one reads its own
   * store slot and `FIELD__NAME` in the environment.
   */
  account?: string,
): ResolvedCredentials {
  if (account !== undefined) assertAccountName(account);
  const resolved: Record<string, string> = {};
  const missing: string[] = [];

  for (const field of spec.fields) {
    const envName = account === undefined ? field.env : accountEnvName(field.env, account);
    const stored =
      adapterId === undefined
        ? undefined
        : account === undefined
          ? store?.get(adapterId, field.name)
          : store?.get(adapterId, field.name, account);
    const value = stored ?? env[envName];
    if (value === undefined || value === "") {
      if (field.required) missing.push(envName);
      continue;
    }
    resolved[field.name] = value;
  }

  if (missing.length > 0) {
    // Named by where they can actually be set, which depends on whether a
    // store is open. Listing environment variables at somebody who manages
    // credentials through the panel sends them to edit a file that is
    // deliberately empty — true, and useless, which is the same failure the
    // store's own startup warning exists to avoid.
    const where =
      store === undefined
        ? `Set them in the environment file.`
        : `Set them in the control panel, or as ${missing.join(", ")} in the environment file.`;
    throw new PontixError(
      "auth_required",
      `Missing required credentials${account === undefined ? "" : ` for account "${account}"`}: ${missing.join(", ")}. ${where}`,
      adapterId === undefined ? {} : { adapterId },
    );
  }

  return Object.freeze(resolved);
}

/**
 * The checks every `persistCredential` makes before it touches anything, so the
 * runtime and the CLI's non-writing stand-ins refuse the same calls.
 *
 * @throws a `PontixError` (`invalid_input`) for a field the adapter did not
 *   declare, or an empty value. Both are programming errors, not conditions.
 */
export function assertPersistable(adapterId: string, spec: CredentialSpec, field: string, value: string): void {
  const declared = spec.fields.map((f) => f.name);
  if (!declared.includes(field)) {
    throw new PontixError(
      "invalid_input",
      `persistCredential: "${field}" is not a credential ${adapterId} declared. Declared: ${declared.join(", ")}.`,
    );
  }
  if (value === "") {
    throw new PontixError("invalid_input", `persistCredential: "${field}" cannot be saved empty.`);
  }
}

/** Redacts secret fields so credentials never reach logs or error payloads. */
export function redact(spec: CredentialSpec, credentials: ResolvedCredentials): Record<string, string> {
  const secretNames = new Set(spec.fields.filter((f) => f.secret).map((f) => f.name));
  return Object.fromEntries(
    Object.entries(credentials).map(([key, value]) => [key, secretNames.has(key) ? "***" : value]),
  );
}
