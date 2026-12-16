import {
  LEGACY_ACCOUNT,
  PontixError,
  canonicalAccount,
  scopeLimitsAccounts,
  scopeSeesTool,
  scopeAllowsAccount,
  type ApiTokenScope,
} from "@pontix/core";
import type { AccountsPort } from "./engine.js";
import { accountDescription } from "./account-argument.js";
import type { CallRestriction } from "./caller.js";
import type { CatalogueTool } from "./catalogue.js";

/**
 * Limits on a caller, applied where the account is known and never loosened.
 *
 * A restriction can only say no. Every rule the operator set (deny, writes,
 * third-party consent) is decided separately and still holds for whatever a
 * restriction lets through.
 */

/** The restriction an API token's scope means. */
export function restrictionFromScope(scope: ApiTokenScope): CallRestriction {
  return {
    sees: (tool) => scopeSeesTool(scope, tool.moduleId, tool.toolName),
    writes: scope.writes,
    accountFilter: (moduleId) => (scopeLimitsAccounts(scope, moduleId) ? (slot) => scopeAllowsAccount(scope, moduleId, slot) : undefined),
  };
}

interface RestrictedTool {
  readonly moduleId: string;
  readonly toolName: string;
  /** The name a client sees. */
  readonly name: string;
  readonly readOnly: boolean;
}

/**
 * Why a restricted caller may not run this tool whatever account it names, or
 * nothing when it may so far. Says what to do, never what was sent.
 */
export function toolRefusal(restriction: CallRestriction, tool: RestrictedTool): PontixError | undefined {
  if (!restriction.sees(tool)) return new PontixError("not_supported", `This token cannot use ${tool.name}.`);
  if (!tool.readOnly && !restriction.writes) {
    return new PontixError("not_supported", `${tool.name} changes things and this token was made without write access. Create a token with writes allowed.`);
  }
  return undefined;
}

/**
 * The refusal for an account the caller may not use. One text for an account
 * outside the limit, one that does not exist and the primary when it is left
 * out, and it does not repeat the name: what a caller may learn about accounts
 * it cannot use is nothing, not even that they exist.
 */
export function accountRefusal(): PontixError {
  return new PontixError("not_supported", "This token may not use that account.");
}

/**
 * The slot an asked-for account would run on, decided without the module's own
 * messages (which list every account): `""` for the primary, the name for
 * another, `undefined` when there is no such account.
 */
export function slotAsked(accounts: AccountsPort, asked: string | undefined): string | undefined {
  const names = accounts.names();
  const primary = accounts.primary();
  const name = asked === undefined ? primary : canonicalAccount(asked, primary, names.slice(1));
  if (!names.includes(name)) return undefined;
  return name === primary ? "" : name;
}

/**
 * A tool as one restricted caller sees it, or `undefined` when it does not
 * exist for that caller: outside its tools, or with no account it may use.
 *
 * Only the accounts it may use are listed, also in the text of the `account`
 * argument. A tool that changes things stays listed when the caller cannot
 * write: it exists, and the call says why it is refused.
 */
export function viewFor(tool: CatalogueTool, restriction: CallRestriction): CatalogueTool | undefined {
  if (!restriction.sees(tool)) return undefined;
  const filter = restriction.accountFilter(tool.moduleId);

  if (tool.accounts === undefined) {
    // A connector's tool that takes no account always runs on the primary; an
    // external server has no accounts, so a limit on them cannot be met.
    const usable = filter === undefined || (tool.source === "connector" && filter(""));
    return usable ? tool : undefined;
  }
  if (filter === undefined) return tool;

  const [primary = ""] = tool.accounts;
  const usable = tool.accounts.filter((name, index) => filter(index === 0 ? "" : name));
  if (usable.length === 0) return undefined;
  const primaryAllowed = filter("");
  return {
    ...tool,
    accounts: usable,
    inputJsonSchema: narrowAccountSchema(tool.inputJsonSchema, usable, primary, { primaryAllowed, legacyAlias: !tool.accounts.includes(LEGACY_ACCOUNT) }),
  };
}

/** The input schema with the `account` argument saying only what this caller may use. */
function narrowAccountSchema(
  schema: Record<string, unknown>,
  usable: readonly string[],
  primary: string,
  { primaryAllowed, legacyAlias }: { readonly primaryAllowed: boolean; readonly legacyAlias: boolean },
): Record<string, unknown> {
  const properties = schema["properties"];
  if (typeof properties !== "object" || properties === null || !("account" in properties)) return schema;
  const required = Array.isArray(schema["required"]) ? (schema["required"] as string[]) : [];
  return {
    ...schema,
    properties: {
      ...properties,
      account: { type: "string", description: accountDescription(usable, primary, { primaryAllowed, legacyAlias: legacyAlias && primaryAllowed }) },
    },
    ...(primaryAllowed || required.includes("account") ? {} : { required: [...required, "account"] }),
  };
}
