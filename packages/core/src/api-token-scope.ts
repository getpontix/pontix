import { isAccountName } from "./accounts.js";
import { MODULE_ID } from "./third-party-consent.js";
import { PRIMARY_RULE_ACCOUNT, onSlot } from "./tool-permissions.js";

/**
 * What an API token may reach. It only ever narrows: the operator's rules, the
 * writes gate and the third-party consent still apply to whatever a scope lets
 * through, so a scope can never open what the control panel closed.
 *
 * `modules` is `"*"` (every connector and external server) or the ones named,
 * each with an optional list of tools and of accounts. An absent list means
 * all. Tool names are the module's own (`search_stations`, not the
 * `fuel_search_stations` a client sees), matched exactly, as write grants are.
 * Accounts are `@primary` or an account name, matched by slot, as grants are:
 * renaming the primary account neither loses nor moves a scope.
 */
export interface ApiTokenScope {
  readonly modules: "*" | { readonly [moduleId: string]: ModuleScope };
  /** Off unless asked for: a tool that changes things needs it. */
  readonly writes: boolean;
}

export interface ModuleScope {
  readonly tools?: readonly string[];
  readonly accounts?: readonly string[];
}

const SCOPE_KEYS = new Set(["modules", "writes"]);
const MODULE_KEYS = new Set(["tools", "accounts"]);

/**
 * The scope a stored value holds, or why it does not parse. An unknown key is
 * a failure, not something to skip: a typo such as `acounts` would otherwise
 * drop a limit the operator wrote and widen the token without a word.
 */
export function parseApiTokenScope(value: unknown): ApiTokenScope | string {
  if (!isRecord(value)) return "scope is not an object";
  if (Object.keys(value).some((key) => !SCOPE_KEYS.has(key))) return "scope has a key that is not modules or writes";
  const { modules, writes } = value;
  if (writes !== undefined && typeof writes !== "boolean") return "writes is not true or false";
  if (modules === "*") return { modules: "*", writes: writes === true };
  if (!isRecord(modules)) return 'modules is not "*" or an object';

  const parsed: Record<string, ModuleScope> = {};
  for (const [id, entry] of Object.entries(modules)) {
    if (!MODULE_ID.test(id)) return `module "${id}" is not a module id`;
    if (!isRecord(entry)) return `module "${id}" is not an object`;
    if (Object.keys(entry).some((key) => !MODULE_KEYS.has(key))) return `module "${id}" has a key that is not tools or accounts`;
    const { tools, accounts } = entry;
    if (tools !== undefined && !(isList(tools) && tools.every((tool) => tool !== ""))) return `tools of "${id}" is not a list of names`;
    if (accounts !== undefined && !(isList(accounts) && accounts.every(isScopeAccount))) {
      return `accounts of "${id}" is not a list of @primary and account names`;
    }
    // A map entry made with defineProperty-free assignment is safe here: the id
    // matched MODULE_ID, so it cannot be `__proto__`.
    parsed[id] = {
      ...(tools === undefined ? {} : { tools: tools as string[] }),
      ...(accounts === undefined ? {} : { accounts: accounts as string[] }),
    };
  }
  return { modules: parsed, writes: writes === true };
}

/** The entry for a module, when the scope reaches it at all. `{}` means all of it. */
export function moduleScope(scope: ApiTokenScope, moduleId: string): ModuleScope | undefined {
  if (scope.modules === "*") return {};
  return Object.hasOwn(scope.modules, moduleId) ? scope.modules[moduleId] : undefined;
}

/** Whether the scope reaches this tool of this module (its own name). Says nothing about writes or accounts. */
export function scopeSeesTool(scope: ApiTokenScope, moduleId: string, toolName: string): boolean {
  const entry = moduleScope(scope, moduleId);
  return entry !== undefined && (entry.tools === undefined || entry.tools.includes(toolName));
}

/** Whether the scope lets a call run on this account slot (`""` is the primary). Strict, as a write grant. */
export function scopeAllowsAccount(scope: ApiTokenScope, moduleId: string, slot: string): boolean {
  const entry = moduleScope(scope, moduleId);
  if (entry === undefined) return false;
  return entry.accounts === undefined || entry.accounts.some((account) => onSlot(account, slot));
}

/** Whether the scope names accounts for this module, which is what makes "any account" not hold. */
export function scopeLimitsAccounts(scope: ApiTokenScope, moduleId: string): boolean {
  return moduleScope(scope, moduleId)?.accounts !== undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isList = (value: unknown): value is unknown[] => Array.isArray(value);
const isScopeAccount = (value: unknown): value is string =>
  typeof value === "string" && (value === PRIMARY_RULE_ACCOUNT || isAccountName(value));

/**
 * Whether the scope may fetch a stored file, from its area and what was
 * recorded when it was saved. The area is `<module>` for the primary account
 * and `<module>@<account>` for another, so the module and the account are known;
 * the tool is known only for files saved since it was recorded.
 *
 * Fails closed: a scope that narrows tools gets no file whose tool is not
 * recorded, and one that narrows accounts gets only those of its accounts.
 */
export function scopeAllowsFile(scope: ApiTokenScope, area: string, savedByTool: string | undefined): boolean {
  const at = area.indexOf("@");
  const moduleId = at === -1 ? area : area.slice(0, at);
  const slot = at === -1 ? "" : area.slice(at + 1);
  const entry = moduleScope(scope, moduleId);
  if (entry === undefined) return false;
  if (entry.accounts !== undefined && !entry.accounts.some((account) => onSlot(account, slot))) return false;
  if (entry.tools !== undefined && (savedByTool === undefined || !entry.tools.includes(savedByTool))) return false;
  return true;
}
