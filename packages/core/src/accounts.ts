import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CredentialSpec } from "./credentials.js";

/**
 * Several accounts of one service.
 *
 * An account name is lowercase letters and digits only, so it can ride in a
 * store key (`module@name`) and in an environment suffix (`__NAME`) without
 * either being ambiguous: `-` and `_` are both already used as separators.
 */
const ACCOUNT_NAME = /^[a-z][a-z0-9]{0,23}$/;

/** The name of the primary account until somebody chooses another. */
export const DEFAULT_ACCOUNT = "principal";

/**
 * What the primary account was called before it was `principal`.
 *
 * Still accepted as another name for the primary account, so agents, scripts
 * and configs written against the old name keep working, and still the primary's
 * label when `principal` is taken by a named account (see `primaryAccount`).
 * New accounts cannot use it, which is what keeps the alias unambiguous.
 */
export const LEGACY_ACCOUNT = "default";

/** Separates a declared environment name from an account suffix. */
export const ACCOUNT_ENV_SEPARATOR = "__";
const ENV_SEPARATOR = ACCOUNT_ENV_SEPARATOR;

/**
 * The account suffix of an environment variable name, as written, when it is
 * an account's variable for the declared name; `undefined` otherwise.
 *
 * The one place that says what "an account's variable" is. Capturing and
 * scrubbing use it as is (any suffix, so nothing of an account is left in the
 * process environment); discovery narrows it to names resolution will read.
 */
export function accountEnvSuffix(declared: string, name: string): string | undefined {
  const prefix = `${declared}${ENV_SEPARATOR}`;
  return name.startsWith(prefix) ? name.slice(prefix.length) : undefined;
}

export function isAccountName(name: string): boolean {
  return ACCOUNT_NAME.test(name);
}

/** @throws when the name could not be told apart in a store key or an environment suffix. */
export function assertAccountName(name: string): void {
  if (!isAccountName(name)) {
    throw new Error(
      `"${name}" is not an account name. Use lowercase letters and digits, starting with a letter, up to 24.`,
    );
  }
}

/** `PONTIX_WALLAPOP_REFRESH_TOKEN` and `work` give `PONTIX_WALLAPOP_REFRESH_TOKEN__WORK`. */
export function accountEnvName(envName: string, account: string): string {
  return `${envName}${ENV_SEPARATOR}${account.toUpperCase()}`;
}

/**
 * Which account a caller means, as the store and resolution want it.
 *
 * The primary account is stored and configured exactly as before accounts
 * existed, so it is spelled `undefined` below this line. Only here does a name
 * become "the primary one".
 */
export function accountSlot(
  account: string | undefined,
  primary: string,
  /** The non-primary accounts that exist; a real one called `default` is not the alias. */
  others: readonly string[] = [],
): string | undefined {
  if (account === undefined) return undefined;
  const name = canonicalAccount(account, primary, others);
  return name === primary ? undefined : name;
}

/**
 * The account a name from outside means: `default` is the primary account's old
 * name, unless an account really called `default` exists, which always wins.
 * The one place the alias is decided; everything else asks here.
 */
export function canonicalAccount(asked: string, primary: string, others: readonly string[]): string {
  return asked === LEGACY_ACCOUNT && !others.includes(asked) ? primary : asked;
}

/** Why a name may not be given to a new account or to the primary, or `undefined` when it may. */
export function reservedAccountName(name: string): string | undefined {
  return name === LEGACY_ACCOUNT
    ? `"${LEGACY_ACCOUNT}" is kept as another name for the primary account. Choose a different name.`
    : undefined;
}

/** Which account is primary for each module that chose one. */
export type PrimaryAccounts = Readonly<Record<string, { readonly primary: string }>>;

/**
 * The primary account of one module, `principal` until one is chosen.
 *
 * @param taken the module's named accounts. A primary nobody has named keeps the
 *   old `default` label when one of them is already called `principal`, so the
 *   module never lists two accounts with one name. Nothing on disk records this:
 *   it follows from what exists, and ends when the primary is named.
 */
export function primaryAccount(accounts: PrimaryAccounts, module: string, taken: readonly string[] = []): string {
  const chosen = accounts[module]?.primary;
  if (chosen !== undefined) return chosen;
  return taken.includes(DEFAULT_ACCOUNT) && !taken.includes(LEGACY_ACCOUNT) ? LEGACY_ACCOUNT : DEFAULT_ACCOUNT;
}

/**
 * Reads `accounts.json` text, keeping only entries that are well formed.
 *
 * Lenient on purpose: a hand-edited file with one bad entry must leave the
 * other modules naming their accounts, not take the server down.
 */
export function parseAccounts(text: string): PrimaryAccounts {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};

  // No prototype, so a hand-edited key such as `__proto__` is just a key and
  // cannot reach `Object.prototype`.
  const accounts: Record<string, { primary: string }> = Object.create(null) as Record<string, { primary: string }>;
  for (const [module, entry] of Object.entries(parsed)) {
    const primary = (entry as { primary?: unknown } | null)?.primary;
    if (typeof primary === "string" && isAccountName(primary)) accounts[module] = { primary };
  }
  return accounts;
}

export function serializeAccounts(accounts: PrimaryAccounts): string {
  const sorted = Object.fromEntries(Object.entries(accounts).sort(([a], [b]) => a.localeCompare(b)));
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

/** Where the primary account names live, beside the panel configuration. */
export function defaultAccountsPath(home: string): string {
  return join(home, ".config", "pontix", "accounts.json");
}

/** An absent or unreadable file means no module has named its primary account. */
export function readAccounts(path: string): PrimaryAccounts {
  try {
    return parseAccounts(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

/**
 * Like `readAccounts`, but a file that exists and cannot be read or parsed is an
 * error rather than "nothing chosen". A missing file is still an empty base.
 *
 * What a writer must use: starting from `{}` because the file was merely
 * unreadable would rewrite it without every other module's primary name.
 */
export function readAccountsStrict(path: string): PrimaryAccounts {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Cannot read ${path}; not rewriting it. Fix or remove the file and try again.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${path} is not valid JSON; not rewriting it. Fix or remove the file and try again.`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} is not a JSON object; not rewriting it. Fix or remove the file and try again.`);
  }
  return parseAccounts(text);
}

/** Written aside and renamed, 0600, like the store: a reader never sees half a file. */
export function writeAccounts(path: string, accounts: PrimaryAccounts): void {
  mkdirSync(dirname(path), { recursive: true });
  const staging = join(dirname(path), `.${process.pid}.accounts.tmp`);
  writeFileSync(staging, serializeAccounts(accounts), { mode: 0o600 });
  renameSync(staging, path);
  chmodSync(path, 0o600);
}

/**
 * Chooses the name of one module's primary account.
 *
 * @param others the module's non-primary accounts, as `discoverAccounts` lists
 *   them after the first entry. A name already among them is refused: two
 *   accounts with one name would make a call naming it ambiguous.
 */
export function setPrimaryAccount(path: string, module: string, primary: string, others: readonly string[]): void {
  assertAccountName(primary);
  const reserved = reservedAccountName(primary);
  if (reserved !== undefined) throw new Error(reserved);
  if (others.includes(primary)) {
    throw new Error(
      `"${primary}" is already another account of ${module}. Remove it, or choose a different name for the primary account.`,
    );
  }
  writeAccounts(path, { ...readAccountsStrict(path), [module]: { primary } });
}

/** What discovery needs from a store: the non-primary accounts it holds. */
export interface AccountLister {
  accountsFor(module: string): string[];
}

/**
 * Every account a module can be served as: the primary one first, then the
 * rest alphabetically. Callers that need to tell them apart should compare
 * with the primary's name rather than rely on position (the `primary`
 * argument is that name, and it always appears exactly once).
 *
 * Found in the store (`module@name`) and in the environment, where an account
 * is a suffix on a declared name (`FIELD__NAME`). A suffix that is not a valid
 * account name is not an account, so a stray variable cannot invent one.
 */
export function discoverAccounts(
  module: string,
  spec: CredentialSpec,
  env: NodeJS.ProcessEnv,
  store: AccountLister | undefined,
  primary: string = DEFAULT_ACCOUNT,
): string[] {
  const found = findAccounts(module, spec, env, store);
  found.delete(primary);
  return [primary, ...[...found].sort()];
}

/**
 * Store or environment accounts that `discoverAccounts` leaves out because they
 * carry the primary account's name: a clash made after the fact, by naming the
 * primary the same as a stored account or by a hand edit. Empty when there is
 * none. Surfaced rather than dropped silently, since an account with
 * credentials that is not served is exactly what somebody would go looking for.
 */
export function accountConflicts(
  module: string,
  spec: CredentialSpec,
  env: NodeJS.ProcessEnv,
  store: AccountLister | undefined,
  primary: string = DEFAULT_ACCOUNT,
): string[] {
  return findAccounts(module, spec, env, store).has(primary) ? [primary] : [];
}

/** Every non-primary account a module has in the store or the environment, alphabetically. */
export function namedAccounts(
  module: string,
  spec: CredentialSpec,
  env: NodeJS.ProcessEnv,
  store: AccountLister | undefined,
): string[] {
  return [...findAccounts(module, spec, env, store)].sort();
}

function findAccounts(
  module: string,
  spec: CredentialSpec,
  env: NodeJS.ProcessEnv,
  store: AccountLister | undefined,
): Set<string> {
  const found = new Set<string>(store?.accountsFor(module) ?? []);
  for (const field of spec.fields) {
    for (const [name, value] of Object.entries(env)) {
      const suffix = accountEnvSuffix(field.env, name);
      if (suffix === undefined || value === undefined || value === "") continue;
      // Resolution reads the upper-case spelling only, so anything else would
      // be listed here and then never found.
      if (suffix !== suffix.toUpperCase()) continue;
      const account = suffix.toLowerCase();
      if (isAccountName(account)) found.add(account);
    }
  }
  return found;
}
