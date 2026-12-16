import { parsePermissions, type DenyRule } from "@pontix/core";

/**
 * One change to a connector's rules in `panel.json`'s `permissions`.
 *
 * Done on the raw value and not on the parsed policy, so that whatever the
 * parser would drop (a grant with a typo, another connector's odd entry) is
 * written back as it was: the panel edits what it understands and leaves the
 * rest of the file alone.
 */
export type PermissionEdit =
  | { readonly op: "addDeny"; readonly rule: DenyRule }
  | { readonly op: "removeDeny"; readonly rule: DenyRule }
  | { readonly op: "addGrant"; readonly tool: string; readonly account: string; readonly confirmedAt: string }
  | { readonly op: "removeGrant"; readonly tool: string; readonly account: string };

/**
 * `unreadable`: the connector's rules (or the whole value) do not parse, or a list
 * in them is not a list, so nothing here may rewrite them. `missing` and
 * `ambiguous`: a removal matched no rule, or more than one.
 */
export type PermissionEditFailure = "unreadable" | "missing" | "ambiguous";

export type PermissionEditResult =
  | { readonly ok: true; readonly permissions: unknown; readonly changed: boolean }
  | { readonly ok: false; readonly reason: PermissionEditFailure };

const DENY_FIELDS = ["access", "tool", "account"] as const;
const GRANT_KEYS = new Set(["tool", "account", "confirmedAt"]);

/**
 * The `permissions` value after the edit. Adding what is already there changes
 * nothing (`changed: false`), so a second click is not a second rule. An entry
 * left empty is dropped, as the account removal does, so the file does not
 * collect empty objects.
 */
export function editPermissions(raw: unknown, moduleId: string, edit: PermissionEdit): PermissionEditResult {
  const { policy } = parsePermissions(raw);
  if (policy.denyAll || policy.connectors.get(moduleId)?.unreadable === true) return { ok: false, reason: "unreadable" };

  const whole = isRecord(raw) ? raw : {};
  const entry = Object.hasOwn(whole, moduleId) ? (whole[moduleId] as Record<string, unknown>) : {};
  // A grants list that is not a list is read as "grants nothing", which is
  // harmless to the server but cannot be appended to without replacing it.
  if (entry["allowWrites"] !== undefined && !Array.isArray(entry["allowWrites"])) return { ok: false, reason: "unreadable" };

  const key = edit.op === "addDeny" || edit.op === "removeDeny" ? "deny" : "allowWrites";
  const list = (entry[key] ?? []) as unknown[];
  const same = (item: unknown): boolean =>
    key === "deny"
      ? sameRule(item, (edit as { rule: DenyRule }).rule)
      : sameGrant(item, (edit as { tool: string }).tool, (edit as { account: string }).account);
  const found = list.filter(same).length;

  let next: unknown[];
  if (edit.op === "addDeny" || edit.op === "addGrant") {
    if (found > 0) return { ok: true, permissions: raw, changed: false };
    next = [...list, edit.op === "addDeny" ? normalised(edit.rule) : { tool: edit.tool, account: edit.account, confirmedAt: edit.confirmedAt }];
  } else {
    if (found === 0) return { ok: false, reason: "missing" };
    // Two grants for one tool and account (a hand edit) are one permission to
    // the engine, so taking it back takes every copy; two equal blocks are not
    // one choice to undo, so those still ask which.
    if (found > 1 && key === "deny") return { ok: false, reason: "ambiguous" };
    next = list.filter((item) => !same(item));
  }

  const { [key]: _old, ...others } = entry;
  const changedEntry = next.length === 0 ? others : { ...others, [key]: next };
  const { [moduleId]: _entry, ...rest } = whole;
  const result = Object.keys(changedEntry).length === 0 ? rest : { ...rest, [moduleId]: changedEntry };
  return { ok: true, permissions: Object.keys(result).length === 0 ? undefined : result, changed: true };
}

function normalised(rule: DenyRule): DenyRule {
  return {
    ...(rule.access === undefined ? {} : { access: rule.access }),
    ...(rule.tool === undefined ? {} : { tool: rule.tool }),
    ...(rule.account === undefined ? {} : { account: rule.account }),
  };
}

/** The same rule: the same fields with the same values, and no other. */
function sameRule(item: unknown, rule: DenyRule): boolean {
  if (!isRecord(item)) return false;
  const keys = Object.keys(item);
  return keys.length === DENY_FIELDS.filter((field) => rule[field] !== undefined).length && DENY_FIELDS.every((field) => item[field] === rule[field]);
}

/** A grant the server would honour for this tool and account; its date does not make it another one. */
function sameGrant(item: unknown, tool: string, account: string): boolean {
  if (!isRecord(item) || Object.keys(item).some((key) => !GRANT_KEYS.has(key))) return false;
  const when = item["confirmedAt"];
  return item["tool"] === tool && item["account"] === account && (when === undefined || typeof when === "string");
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
