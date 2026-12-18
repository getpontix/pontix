import { accountEnvName, assertAccountName } from "./accounts.js";
import { PontixError } from "./errors.js";
import { ServerUrlError, normalizeServerUrl, serverUrlField } from "./server-url.js";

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
  /**
   * `"serverUrl"` marks the address of a service the person hosts themselves:
   * the one place their token is sent. At most one per connector, required and
   * not secret (`validateServerUrlField` refuses anything else).
   *
   * Core checks it in one place (https, no user info, query or fragment, no path
   * tricks) and the adapter receives it **already normalised**: a trailing slash,
   * a lower-case host. A stored or environment value that fails the check stops
   * the session before it is built. Absent means an ordinary field.
   */
  readonly kind?: "serverUrl";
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

  // The saved address wins over the environment's, like every saved value. So a
  // secret the environment supplies for a different address is not used: it would
  // be sent to a server it was not issued by. What is saved was saved for the
  // saved address, and stays good.
  const urlField = serverUrlField(spec);
  const readStored = (name: string): string | undefined =>
    adapterId === undefined ? undefined : account === undefined ? store?.get(adapterId, name) : store?.get(adapterId, name, account);
  const envElsewhere =
    urlField !== undefined && addressesDiffer(readStored(urlField.name), env[account === undefined ? urlField.env : accountEnvName(urlField.env, account)]);
  let ignoredEnv = false;

  for (const field of spec.fields) {
    const envName = account === undefined ? field.env : accountEnvName(field.env, account);
    const stored = readStored(field.name);
    let fromEnv = env[envName];
    if (envElsewhere && stored === undefined && fromEnv !== undefined && (field.secret || field.setBy === "login")) {
      fromEnv = undefined;
      ignoredEnv = true;
    }
    const value = stored ?? fromEnv;
    if (value === undefined || value === "") {
      if (field.required) missing.push(envName);
      continue;
    }
    resolved[field.name] = field.kind === "serverUrl" ? checkedServerUrl(field, envName, value, adapterId) : value;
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
    const mismatch = ignoredEnv
      ? " The saved server address is used, and the environment names a different one, so the secrets in the environment were not used: sign in again, or clear the saved address."
      : "";
    throw new PontixError(
      "auth_required",
      `Missing required credentials${account === undefined ? "" : ` for account "${account}"`}: ${missing.join(", ")}. ${where}${mismatch}`,
      adapterId === undefined ? {} : { adapterId },
    );
  }

  return Object.freeze(resolved);
}

/** Whether two supplied addresses, both present, are not the same server once normalised. */
function addressesDiffer(saved: string | undefined, fromEnv: string | undefined): boolean {
  if (saved === undefined || saved === "" || fromEnv === undefined || fromEnv === "") return false;
  try {
    return normalizeServerUrl(saved) !== normalizeServerUrl(fromEnv);
  } catch {
    return true;
  }
}

/**
 * The server URL a connector will talk to, or a refusal that names the field and
 * where it was set, never the address itself.
 */
function checkedServerUrl(field: CredentialField, where: string, value: string, adapterId: string | undefined): string {
  try {
    return normalizeServerUrl(value);
  } catch (error) {
    const reason = error instanceof ServerUrlError ? error.message : "It is not an acceptable address.";
    throw new PontixError(
      "invalid_input",
      `The server URL "${field.name}" (${where}) cannot be used. ${reason}`,
      adapterId === undefined ? {} : { adapterId },
    );
  }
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
