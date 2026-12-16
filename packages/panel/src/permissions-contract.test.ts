import { parsePermissions, type DenyRule, type WriteGrant } from "@pontix/core";
import { refusal } from "@pontix/mcp-runtime";
import { describe, expect, it } from "vitest";
import { permissionView } from "./permissions.js";

/**
 * What the panel shows and what the server does must be one decision. The panel
 * reads the rules with core's matching; the server decides with the engine. This
 * runs both over a matrix of rules, accounts and `--allow-writes` flags and
 * compares them account by account, so a change to one that forgets the other
 * fails here and not in front of the owner.
 */

const MODULE = "shop";
const TOOLS = [
  { name: "shop_look", readOnly: true },
  { name: "shop_chats", readOnly: true, thirdPartyData: ["names"] },
  { name: "shop_buy", readOnly: false },
  { name: "shop_message", readOnly: false, thirdPartyData: ["names"] },
] as const;

const ACCOUNT_SETS: readonly { name: string; primary: boolean }[][] = [
  [{ name: "principal", primary: true }],
  [{ name: "principal", primary: true }, { name: "work", primary: false }],
  // The primary renamed: a rule bound to the slot still reaches it.
  [{ name: "casa", primary: true }, { name: "work", primary: false }],
  // A real account called `default` next to a primary: the alias is not the primary.
  [{ name: "principal", primary: true }, { name: "default", primary: false }],
];

const DENIES: readonly (readonly DenyRule[])[] = [
  [],
  [{ access: "write" }],
  [{ access: "read" }],
  [{ access: "third_party" }],
  [{ tool: "buy" }],
  [{ tool: "shop_buy" }],
  [{ account: "work" }],
  [{ account: "@primary" }],
  [{ account: "casa" }],
  [{ account: "default" }],
  [{ tool: "buy", account: "work" }],
  [{ access: "write", account: "@primary" }],
  [{ access: "read" }, { tool: "message", account: "work" }],
  [{}],
];

const GRANTS: readonly (readonly WriteGrant[])[] = [
  [],
  [{ tool: "buy", account: "@primary" }],
  [{ tool: "buy", account: "work" }],
  [{ tool: "message", account: "work" }, { tool: "buy", account: "@primary" }],
  [{ tool: "buy", account: "casa" }],
];

const FLAGS: readonly (boolean | readonly string[] | undefined)[] = [
  undefined,
  false,
  true,
  ["shop"],
  ["shop:work"],
  ["shop:principal"],
  ["shop:casa"],
  ["shop:default"],
  ["shop_buy"],
  ["shop_buy:work"],
  ["other"],
];

describe("the panel and the engine agree on what a rule does", () => {
  it("over every combination of rules, grants, flags and accounts", () => {
    let compared = 0;
    for (const accounts of ACCOUNT_SETS) {
      for (const deny of DENIES) {
        for (const allowWrites of GRANTS) {
          for (const flag of FLAGS) {
            const raw = { [MODULE]: { deny, allowWrites } };
            const { policy } = parsePermissions(raw);
            const open = parsePermissions({ [MODULE]: { allowWrites } }).policy;
            const view = permissionView({ moduleId: MODULE, tools: TOOLS, accounts, raw, allowWrites: flag });
            const primary = accounts.find((account) => account.primary)?.name ?? "";
            const others = accounts.filter((account) => !account.primary).map((account) => account.name);

            for (const tool of TOOLS) {
              const origin = { moduleId: MODULE, qualifiedName: tool.name, toolName: tool.name.slice(MODULE.length + 1) };
              for (const shown of view.access.get(tool.name) ?? []) {
                const account = accounts.find((candidate) => candidate.name === shown.account);
                const calling = {
                  slot: account?.primary === true ? "" : shown.account,
                  primaryName: primary,
                  boundPrimary: primary,
                  legacyPrimary: !others.includes("default"),
                };
                const where = JSON.stringify({ accounts: accounts.map((a) => a.name), deny, allowWrites, flag, tool: tool.name, account: shown.account });
                const options = { permissions: policy, allowWrites: flag, allowThirdPartyData: true };

                const decided = refusal(tool, origin, options, calling);
                expect(shown.blocked, where).toBe(decided?.gate === "denied");

                // Whether something opens the write, apart from a block: asked of the engine with no denies.
                const unblocked = refusal(tool, origin, { ...options, permissions: open }, calling);
                expect(shown.opened !== undefined, where).toBe(!tool.readOnly && unblocked?.gate !== "writes");
                if (!tool.readOnly && !shown.blocked) expect(decided?.gate === "writes", where).toBe(shown.opened === undefined);
                compared += 1;
              }
            }
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(5000);
  });

  it("blocks every tool, on every account, when the connector's rules cannot be read", () => {
    const view = permissionView({
      moduleId: MODULE,
      tools: TOOLS,
      accounts: ACCOUNT_SETS[1] ?? [],
      raw: { [MODULE]: { deny: "everything" } },
      allowWrites: true,
    });

    expect(view.permissions.state).toBe("unreadable");
    for (const shown of [...view.access.values()].flat()) expect(shown.blocked).toBe(true);
  });
});
