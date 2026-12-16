import type { TokenFormModule } from "../api-tokens-api.js";
import { format as fmt, type Locale, type Strings } from "./i18n.js";

/**
 * What the "API access" controls know, apart from markup and the DOM.
 *
 * The server decides what a token may be made for and checks the request again;
 * this file keeps the form's choices, says what they mean in words (the owner
 * confirms the words, not the JSON) and builds the one request that sends them.
 */

export type FormModule = TokenFormModule;

/** A token as `GET /api/tokens` lists it. Never carries its hash or its secret. */
export interface TokenRow {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly expiresAt?: string;
  readonly expired: boolean;
  readonly scope: {
    readonly modules: "*" | { readonly [id: string]: { readonly tools?: readonly string[]; readonly accounts?: readonly string[] } };
    readonly writes: boolean;
  };
}

export interface TokensAnswer {
  readonly state: "ok" | "unreadable";
  readonly baseUrl: string;
  readonly baseUrlIsDefault: boolean;
  readonly modules: readonly FormModule[];
  readonly tokens: readonly TokenRow[];
  readonly problems: readonly { readonly path: string; readonly reason: string }[];
  readonly file?: string;
  readonly reason?: string;
}

/** The days the expiry choice offers, and "never" said on purpose. */
export const EXPIRIES = ["30", "90", "365", "never"] as const;
export type Expiry = (typeof EXPIRIES)[number];
export const DEFAULT_EXPIRY: Expiry = "90";

export interface ModuleChoice {
  /** Ticked tools; none ticked means every tool. */
  readonly tools: readonly string[];
  /** Ticked accounts, as the server stores them (`@primary` for the main one); none means every account. */
  readonly accounts: readonly string[];
}

export interface Draft {
  name: string;
  /** Neither is chosen at first: a token that reaches everything is a decision, not a default. */
  reach: "" | "all" | "chosen";
  modules: Record<string, ModuleChoice>;
  writes: boolean;
  expiry: Expiry;
}

export function emptyDraft(): Draft {
  return { name: "", reach: "", modules: {}, writes: false, expiry: DEFAULT_EXPIRY };
}

/** A token's secret, shown once. Held only until the owner says Done. */
export interface CreatedToken {
  readonly name: string;
  readonly secret: string;
}

export type TokenDialog = { readonly id: string; readonly name: string };

export interface TokensPane {
  answer: TokensAnswer | null;
  /** The last read failed, as opposed to not having happened yet. */
  failed: boolean;
  formOpen: boolean;
  draft: Draft;
  /** What the form refused with, as a dictionary key; null when it did not. */
  formError: FormErrorKey | null;
  creating: boolean;
  created: CreatedToken | null;
  /** The revoke confirmation, when open. */
  dialog: TokenDialog | null;
  /** Said under the list after a revoke that did not go through. */
  listError: ListErrorKey | null;
}

export function emptyTokensPane(): TokensPane {
  return { answer: null, failed: false, formOpen: false, draft: emptyDraft(), formError: null, creating: false, created: null, dialog: null, listError: null };
}

export type FormErrorKey = "errName" | "errReach" | "errModules" | "errGone" | "errBusy" | "errUnreadable" | "errGeneric";
export type ListErrorKey = "revokeFailed" | "errBusy" | "errUnreadable";

/** Whether the form can be sent, and if not the first thing to fix. */
export function checkDraft(draft: Draft, modules: readonly FormModule[]): FormErrorKey | null {
  const name = draft.name.trim();
  if (name === "" || name.length > 80) return "errName";
  if (draft.reach === "") return "errReach";
  if (draft.reach === "chosen" && !modules.some((module) => draft.modules[module.id] !== undefined)) return "errModules";
  return null;
}

/** The request that makes this token. Only called for a draft `checkDraft` passed. */
export function buildRequest(draft: Draft, modules: readonly FormModule[]): { name: string; scope: unknown; expiresInDays: number | null } {
  const chosen = Object.fromEntries(
    modules.flatMap((module) => {
      const choice = draft.modules[module.id];
      if (choice === undefined) return [];
      return [
        [
          module.id,
          {
            ...(choice.tools.length === 0 ? {} : { tools: choice.tools }),
            ...(choice.accounts.length === 0 ? {} : { accounts: choice.accounts }),
          },
        ],
      ];
    }),
  );
  return {
    name: draft.name.trim(),
    scope: { modules: draft.reach === "all" ? "*" : chosen, writes: draft.writes },
    expiresInDays: draft.expiry === "never" ? null : Number(draft.expiry),
  };
}

/** The account as the owner knows it: the main one by its name today, whatever it is stored as. */
function accountName(module: FormModule | undefined, stored: string): string {
  if (stored !== "@primary") return stored;
  return module?.accounts.find((account) => account.primary)?.name ?? stored;
}

interface ReachScope {
  readonly modules: TokenRow["scope"]["modules"];
}

/** One module of a scope in plain words: its name, and what it is limited to. */
function reachItem(t: Strings["tokens"], id: string, entry: { readonly tools?: readonly string[]; readonly accounts?: readonly string[] }, modules: readonly FormModule[]): string {
  const module = modules.find((candidate) => candidate.id === id);
  const a = module?.name ?? id;
  // An empty list is "no limit": the form never sends one, and a ticked-nothing choice means all.
  const tools = entry.tools === undefined || entry.tools.length === 0 ? undefined : entry.tools.join(", ");
  const accounts = entry.accounts === undefined || entry.accounts.length === 0 ? undefined : entry.accounts.map((account) => accountName(module, account)).join(", ");
  if (tools !== undefined && accounts !== undefined) return fmt(t.scopeItemBoth, { a, b: tools, c: accounts });
  if (tools !== undefined) return fmt(t.scopeItemTools, { a, b: tools });
  if (accounts !== undefined) return fmt(t.scopeItemAccounts, { a, b: accounts });
  return a;
}

/** What a scope reaches, in plain words. A module that is no longer offered keeps its id. */
export function reachWords(scope: ReachScope, t: Strings["tokens"], modules: readonly FormModule[]): string {
  if (scope.modules === "*") return t.reachAll;
  return Object.entries(scope.modules)
    .map(([id, entry]) => reachItem(t, id, entry, modules))
    .join("; ");
}

/** The expiry date the choice means, from `now`. */
export function expiryDate(expiry: Expiry, now: number): Date | undefined {
  return expiry === "never" ? undefined : new Date(now + Number(expiry) * 86_400_000);
}

/** A date as a person reads it, in the panel's language. */
export function dateWords(value: Date | string, locale: Locale): string {
  return new Date(value).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
}

/** What this token will be able to do, in sentences, from what the form holds now. */
export function summaryWords(draft: Draft, modules: readonly FormModule[], t: Strings["tokens"], locale: Locale, now: number): string[] {
  const reach =
    draft.reach === ""
      ? t.summaryNoReach
      : draft.reach === "all"
        ? t.summaryAll
        : Object.keys(draft.modules).filter((id) => modules.some((module) => module.id === id)).length === 0
          ? t.summaryNoModules
          : fmt(t.summaryReach, {
              a: modules
                .flatMap((module) => (draft.modules[module.id] === undefined ? [] : [reachItem(t, module.id, draft.modules[module.id] as ModuleChoice, modules)]))
                .join("; "),
            });
  const date = expiryDate(draft.expiry, now);
  return [reach, draft.writes ? t.summaryWrites : t.summaryReadOnly, date === undefined ? t.summaryNever : fmt(t.summaryExpires, { a: dateWords(date, locale) })];
}

/** The example call, with a variable where the secret goes: the example is safe to copy and to keep. */
export function curlExample(baseUrl: string): string {
  return `curl -H "Authorization: Bearer $PONTIX_API_TOKEN" ${baseUrl}/tools`;
}

/** Flips one value in a list, keeping the order it was ticked in. */
export function toggled(list: readonly string[], value: string): string[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}
