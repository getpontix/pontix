import { describe, expect, it, vi } from "vitest";
import type { ModulesAnswer, PermissionRequest } from "./api.js";
import type { PanelModule } from "./contract.js";
import { LOCALES, STRINGS, type Locale } from "./i18n.js";
import { createPermissionController } from "./permissions-controller.js";
import { emptyState, stringsFor, type AppState } from "./state.js";
import { modulesView } from "./views/modules.js";
import { permissionDialogMarkup } from "./views/permissions.js";

type Access = { account: string; blocked: boolean; opened?: "grant" | "flag"; blockedBy?: number[]; flagUnknown?: true };
/** What the server would add: available when not blocked and, for a write, opened. */
const served = (readOnly: boolean, entries: Access[]): NonNullable<PanelModule["tools"][number]["access"]> =>
  entries.map((entry) => ({ ...entry, available: !entry.blocked && (readOnly || entry.opened !== undefined) }));
type Rules = NonNullable<PanelModule["permissions"]>;

const TOOLS = (access: (tool: string) => Access[]): PanelModule["tools"] => [
  { name: "shop_look", readOnly: true, description: "Looks.", access: served(true, access("look")) },
  { name: "shop_buy", readOnly: false, description: "Buys a thing for you. <b>Careful</b>.", access: served(false, access("buy")) },
];

function module(over: { accounts?: string[]; access?: (tool: string) => Access[]; permissions?: Partial<Rules> | undefined; withRules?: boolean }): PanelModule {
  const names = over.accounts ?? ["principal"];
  const accounts = names.map((name, index) => ({ name, primary: index === 0, credentials: [] }));
  return {
    id: "shop",
    displayName: "Shop",
    homepage: "https://shop.example",
    sourceKind: "private_api",
    category: "other",
    enabled: true,
    configured: true,
    credentials: [],
    accounts,
    tools: TOOLS(over.access ?? ((): Access[] => names.map((account) => ({ account, blocked: false })))),
    ...(over.withRules === false ? {} : { permissions: { state: "ok", rules: [], grants: [], ...over.permissions } }),
  } as PanelModule;
}

function render(mod: PanelModule, locale: Locale = "en", scope?: string): string {
  const state: AppState = emptyState(locale);
  state.modules = [mod];
  if (scope !== undefined) state.perm.scope["shop"] = scope;
  return modulesView(state);
}

describe("the tools table with permissions", () => {
  it("offers Block on a read tool and Block and Allow on a write tool, for one account, with no selector", () => {
    const html = render(module({}));

    expect(html).not.toContain("data-perm-scope");
    expect(html).toContain('data-perm-deny="add" data-module="shop" data-tool="look">Block<');
    expect(html).toContain('data-perm-deny="add" data-module="shop" data-tool="buy">Block<');
    // One account: a grant is for that account, stored as the primary.
    expect(html).toContain('data-perm-allow data-module="shop" data-tool="buy" data-account="@primary">Allow changes<');
    expect(html).toContain("Off: it cannot change data until you allow it");
    expect(html).toContain("Available");
  });

  it("leaves the table as it was for a panel that sends no permissions", () => {
    const html = render(module({ withRules: false }));

    expect(html).not.toContain("data-perm");
    expect(html).not.toContain("<th>Access</th>");
  });

  it("with several accounts offers a selector, and no Allow while all accounts is chosen", () => {
    const html = render(module({ accounts: ["principal", "work"] }));

    expect(html).toContain('data-perm-scope="shop"');
    expect(html).toContain('<option value="*" selected>All accounts</option>');
    expect(html).toContain('<option value="work">work</option>');
    expect(html).toContain('<label for="perm-scope-shop">');
    expect(html).not.toContain("data-perm-allow");
    expect(html).toContain("To allow it, choose an account.");
    // Blocking all accounts has no account field.
    expect(html).toContain('data-perm-deny="add" data-module="shop" data-tool="buy">Block<');
  });

  it("with an account chosen acts on that account: Allow for it, a block that names it", () => {
    const html = render(module({ accounts: ["principal", "work"] }), "en", "work");

    expect(html).toContain('<option value="work" selected>work</option>');
    expect(html).toContain('data-perm-allow data-module="shop" data-tool="buy" data-account="work">Allow changes<');
    expect(html).toContain('data-perm-deny="add" data-module="shop" data-tool="look" data-account="work">Block<');
    const primary = render(module({ accounts: ["principal", "work"] }), "en", "principal");
    expect(primary).toContain('data-tool="buy" data-account="@primary">Allow changes<');
  });

  it("falls back to all accounts when the chosen account is gone", () => {
    expect(render(module({ accounts: ["principal", "work"] }), "en", "ghost")).toContain('<option value="*" selected>');
  });

  it("shows a grant as allowed with Revoke, and the flag as allowed with no Revoke", () => {
    const grant = render(module({ access: (tool) => [{ account: "principal", blocked: false, ...(tool === "buy" ? { opened: "grant" as const } : {}) }] }));
    expect(grant).toContain("Allowed to change data");
    expect(grant).toContain('data-perm-revoke data-module="shop" data-tool="buy" data-account="@primary">Remove permission to change<');
    expect(grant).not.toContain("data-perm-allow");

    const flag = render(module({ access: (tool) => [{ account: "principal", blocked: false, ...(tool === "buy" ? { opened: "flag" as const } : {}) }] }));
    expect(flag).toContain("--allow-writes option");
    expect(flag).toContain("You can block it here, but not revoke it");
    expect(flag).not.toContain("data-perm-revoke");
    expect(flag).not.toContain("data-perm-allow");
    expect(flag).toContain('data-perm-deny="add"');
  });

  it("says which accounts a write is allowed on when all are shown", () => {
    const html = render(
      module({ accounts: ["principal", "work"], access: (tool) => [{ account: "principal", blocked: false }, { account: "work", blocked: false, ...(tool === "buy" ? { opened: "grant" as const } : {}) }] }),
    );

    expect(html).toContain("Allowed to change data on work");
  });

  it("offers Unblock for the block this page would add, and none when another rule blocks it", () => {
    const blocked = (account: string): Access => ({ account, blocked: true });
    const exact = render(module({ access: () => [blocked("principal")], permissions: { rules: [{ rule: { tool: "look" }, reopens: [] }] } }));
    expect(exact).toContain('data-perm-deny="remove" data-module="shop" data-tool="look">Unblock<');
    expect(exact).toContain("<strong>Blocked</strong>");

    // Several rules: the list below says which. One rule: it is named here.
    const several = render(
      module({
        access: () => [{ ...blocked("principal"), blockedBy: [0, 1] }],
        permissions: { rules: [{ rule: { access: "read" }, reopens: [] }, { rule: { access: "third_party" }, reopens: [] }] },
      }),
    );
    expect(several).toContain("Blocked by another rule. See the rules below.");
    expect(several).not.toContain('data-tool="look">');

    const one = render(module({ access: () => [{ ...blocked("principal"), blockedBy: [0] }], permissions: { rules: [{ rule: { access: "read" }, reopens: [] }] } }));
    expect(one).toContain("Blocked by this rule: ");
    expect(one).not.toContain("Blocked by another rule");
    expect(render(module({ access: () => [{ ...blocked("principal"), blockedBy: [0] }], permissions: { rules: [{ rule: { access: "read" }, reopens: [] }] } }), "es")).toContain("Bloqueada por esta regla: ");
  });

  it("puts what the tool is in one cell and everything to do about it in the other", () => {
    const html = render(module({}));

    expect(html.match(/<th role="columnheader">/g)).toHaveLength(2);
    // Name, kind, description, in that order, in the first cell.
    expect(html).toMatch(/<td role="cell" class="tool"><div class="tname">shop_buy<\/div><div class="kind">writes<\/div><div class="what"/);
    expect(html).not.toContain("colspan");
  });

  it("says a write is not known, not off, when the server did not report its flag", () => {
    const html = render(module({ access: (tool) => [{ account: "principal", blocked: false, ...(tool === "buy" ? { flagUnknown: true as const } : {}) }] }));
    expect(html).toContain("Not known: the server did not say whether --allow-writes opens it");
    expect(html).not.toContain("Off: it cannot change data until you allow it");
    expect(render(module({ access: (tool) => [{ account: "principal", blocked: false, ...(tool === "buy" ? { flagUnknown: true as const } : {}) }] }), "es")).toContain(
      "No se sabe: el servidor no indica si --allow-writes la abre",
    );
  });

  it("says both when one account is open and another is not known", () => {
    const html = render(
      module({
        accounts: ["principal", "work"],
        access: (tool) => [
          { account: "principal", blocked: false, ...(tool === "buy" ? { opened: "grant" as const } : {}) },
          { account: "work", blocked: false, ...(tool === "buy" ? { flagUnknown: true as const } : {}) },
        ],
      }),
    );
    expect(html).toContain("Allowed to change data on principal");
    expect(html).toContain("Not known: the server did not say whether --allow-writes opens it");
  });

  it("warns on the row that a blocked write is open and will run again when unblocked", () => {
    const html = render(module({ access: (tool) => [{ account: "principal", blocked: true, ...(tool === "buy" ? { opened: "grant" as const } : {}) }] }));

    expect(html).toContain("It was allowed to change data and will run again if you unblock it.");
  });

  it("names the accounts a tool is blocked on when only some are", () => {
    const html = render(module({ accounts: ["principal", "work"], access: () => [{ account: "principal", blocked: false }, { account: "work", blocked: true }] }));

    expect(html).toContain("Blocked on work");
  });

  it("turns the quick blocks into unblocks when their rule is there, for the chosen scope", () => {
    const html = render(module({ permissions: { rules: [{ rule: { access: "write" }, reopens: [] }] } }));
    expect(html).toContain('data-perm-deny="remove" data-module="shop" data-access="write">Unblock all that change data<');
    expect(html).toContain('data-perm-deny="add" data-module="shop" data-access="read">Block all that only read<');
    expect(html).toContain('data-perm-deny="add" data-module="shop" data-access="third_party">Block all that return other people');

    const scoped = render(module({ accounts: ["principal", "work"] }), "en", "work");
    expect(scoped).toContain('data-access="write" data-account="work">Block all that change data<');
    expect(scoped).toContain("Quick blocks for work");
  });

  it("lists every rule and grant in words, each with Remove, escaped", () => {
    const html = render(
      module({
        accounts: ["casa", "work"],
        permissions: {
          rules: [
            { rule: {}, reopens: [] },
            { rule: { access: "write", account: "@primary" }, reopens: [] },
            { rule: { tool: "<img src=x>", access: "read", account: "work" }, reopens: [] },
            { rule: { access: "third_party" }, reopens: [] },
          ],
          grants: [{ tool: "buy", account: "@primary", confirmedAt: "2026-12-16T10:00:00.000Z" }],
        },
      }),
    );

    expect(html).toContain("Everything is blocked");
    // The primary by the name it has now.
    expect(html).toContain("All tools that change data are blocked (account casa)");
    expect(html).toContain("&lt;img src=x&gt; is blocked when it only reads (account work)");
    expect(html).not.toContain("<img src=x>");
    expect(html).toContain("All tools that return other people&#39;s data are blocked");
    expect(html).toContain("buy may change data on casa, confirmed 2026-12-16");
    expect(html).toContain('data-perm-remove-rule="2" data-module="shop"');
    expect(html).toContain('data-perm-remove-grant="0" data-module="shop"');
    expect(html).toContain('aria-label="Remove: Everything is blocked"');
  });

  it("says in words that a rule or a grant matches no tool, in both languages", () => {
    const mod = module({ permissions: { rules: [{ rule: { tool: "typo" }, reopens: [], matchesNoTool: true }, { rule: { tool: "look" }, reopens: [] }], grants: [{ tool: "gone", account: "@primary", matchesNoTool: true }] } });

    const html = render(mod);
    expect(html.match(/It names a tool this connector does not have, so it matches nothing\./g)).toHaveLength(2);
    expect(render(mod, "es").match(/Nombra una herramienta que este conector no tiene/g)).toHaveLength(2);
    expect(render(module({ permissions: { rules: [{ rule: { tool: "look" }, reopens: [] }] } }))).not.toContain("matches nothing");
  });

  it("says there are no rules when there are none", () => {
    expect(render(module({}))).toContain("No rules yet.");
  });

  it("says the connector is blocked and how to fix it, and offers no control, when the rules cannot be read", () => {
    const html = render(module({ access: () => [{ account: "principal", blocked: true }], permissions: { state: "unreadable" } }));

    expect(html).toContain("Pontix cannot read the rules for Shop in panel.json, so every tool of this connector is blocked.");
    expect(html).toContain("<strong>Blocked</strong>");
    expect(html).not.toContain("data-perm-deny");
    expect(html).not.toContain("data-perm-allow");
    expect(html).not.toContain("data-perm-remove");
    expect(html).not.toContain("Rules for Shop");
  });

  it("says the editing is off, without saying blocked, when the rules cannot be changed safely", () => {
    const html = render(module({ permissions: { state: "locked", rules: [{ rule: { access: "read" }, reopens: [] }] } }));

    expect(html).toContain("have a shape this page cannot change");
    expect(html).not.toContain("data-perm-deny");
    expect(html).toContain("All tools that only read are blocked");
    expect(html).not.toContain("data-perm-remove");
  });
});

describe("the same states in Spanish", () => {
  it("words each one in Spanish, with no placeholder left and no English control", () => {
    const states = [
      module({}),
      module({ accounts: ["principal", "work"] }),
      module({ access: (tool) => [{ account: "principal", blocked: false, ...(tool === "buy" ? { opened: "grant" as const } : {}) }] }),
      module({ access: (tool) => [{ account: "principal", blocked: false, ...(tool === "buy" ? { opened: "flag" as const } : {}) }] }),
      module({ access: () => [{ account: "principal", blocked: true }], permissions: { rules: [{ rule: { tool: "look" }, reopens: [] }], grants: [{ tool: "buy", account: "@primary" }] } }),
      module({ permissions: { state: "unreadable" } }),
      module({ permissions: { state: "locked" } }),
    ];
    for (const mod of states) {
      const html = render(mod, "es");
      expect(html).not.toMatch(/\{[a-z]\}/);
      expect(html).not.toContain(">Block<");
      expect(html).not.toContain(">Allow changes<");
      expect(html).not.toContain("Unblock");
    }
    const html = render(module({}), "es");
    expect(html).toContain(">Bloquear<");
    expect(html).toContain(">Permitir cambios<");
    expect(html).toContain("Apagada: no puede cambiar datos hasta que la permitas");
    expect(render(module({ accounts: ["principal", "work"] }), "es")).toContain("Todas las cuentas");
  });

  it("keeps jargon out of the interface and uses tú, in both languages", () => {
    for (const locale of LOCALES) {
      const text = JSON.stringify(STRINGS[locale].permissions);
      expect(text, locale).not.toMatch(/\b(deny|slot|denegar)\b/i);
    }
    const es = JSON.stringify(STRINGS.es.permissions);
    expect(es).not.toMatch(/\b(usted|ustedes|podés|tenés|querés|elegí|hacé|mirá|corregí)\b/i);
    expect(es).not.toMatch(/\b(deny|slot)\b/i);
  });
});

describe("the dialogs", () => {
  const withDialog = (dialog: AppState["perm"]["dialog"], locale: Locale = "en"): AppState => {
    const state = emptyState(locale);
    state.modules = [module({ accounts: ["casa", "work"] })];
    state.perm.dialog = dialog;
    return state;
  };

  it("is nothing when none is open", () => {
    expect(permissionDialogMarkup(withDialog(null))).toBe("");
  });

  it("names the tool, the account and what the tool does, and says it may change or delete data", () => {
    const html = permissionDialogMarkup(withDialog({ kind: "allow", id: "shop", tool: "buy", account: "@primary" }));

    expect(html).toContain("Let the AI run buy?");
    expect(html).toContain("Connector Shop, account casa");
    expect(html).toContain("may change or delete data in this account");
    expect(html).toContain("Buys a thing for you. &lt;b&gt;Careful&lt;/b&gt;.");
    expect(html).toContain("data-dialog-confirm");
    expect(html).toContain("data-dialog-cancel");
    expect(html).toContain('id="mcpDialogTitle"');
  });

  it("says in Spanish too, and warns about what an unblock lets through", () => {
    const allow = permissionDialogMarkup(withDialog({ kind: "allow", id: "shop", tool: "buy", account: "work" }, "es"));
    expect(allow).toContain("¿Dejar que la IA ejecute buy?");
    expect(allow).toContain("Conector Shop, cuenta work");

    const reopen = permissionDialogMarkup(withDialog({ kind: "reopen", id: "shop", rule: { access: "write" }, tools: ["buy", "<x>"] }));
    expect(reopen).toContain("Let the AI run these again?");
    expect(reopen).toContain("run buy, &lt;x&gt; again");
    expect(reopen).toContain(">Unblock<");
  });

  it("every string it uses exists in both languages", () => {
    for (const locale of LOCALES) expect(stringsFor(emptyState(locale)).permissions.allowTitle).toContain("{a}");
  });
});

describe("the actions", () => {
  function setup(mod: PanelModule = module({ permissions: { rules: [{ rule: { access: "write" }, reopens: ["buy"] }, { rule: { access: "read" }, reopens: [] }], grants: [{ tool: "buy", account: "@primary" }] } })) {
    const state = emptyState("en");
    state.token = "tok";
    state.modules = [mod];
    const sent: [string, PermissionRequest, string | null][] = [];
    const deps = {
      state,
      change: vi.fn(async (id: string, request: PermissionRequest, token: string | null): Promise<ModulesAnswer> => {
        sent.push([id, request, token]);
        return { modules: [mod] };
      }),
      t: () => stringsFor(state),
      toast: vi.fn(),
      redraw: vi.fn(),
      reload: vi.fn(),
      refusedAsUnreadable: vi.fn(() => false),
    };
    return { state, sent, deps, controller: createPermissionController(deps) };
  }

  it("blocks and unblocks without asking, when nothing would be let through", async () => {
    const { sent, controller, state } = setup();

    await controller.addDeny("shop", { access: "read", account: "work" });
    await controller.removeDeny("shop", { access: "read" });

    expect(sent).toEqual([
      ["shop", { op: "addDeny", access: "read", account: "work" }, "tok"],
      ["shop", { op: "removeDeny", access: "read" }, "tok"],
    ]);
    expect(state.perm.dialog).toBeNull();
  });

  it("asks before taking off a block that a grant or the flag keeps closed, and sends nothing until confirmed", async () => {
    const { sent, controller, state } = setup();

    await controller.removeDeny("shop", { access: "write" });
    expect(sent).toEqual([]);
    expect(state.perm.dialog).toEqual({ kind: "reopen", id: "shop", rule: { access: "write" }, tools: ["buy"] });

    await controller.confirmDialog();
    expect(sent).toEqual([["shop", { op: "removeDeny", access: "write" }, "tok"]]);
    expect(state.perm.dialog).toBeNull();
  });

  it("asks the same when the block is removed from the list of rules, and cancel sends nothing", async () => {
    const { sent, controller, state } = setup();

    await controller.removeRule("shop", 0);
    expect(state.perm.dialog?.kind).toBe("reopen");
    controller.closeDialog();

    expect(sent).toEqual([]);
    expect(state.perm.dialog).toBeNull();
    await controller.removeRule("shop", 1);
    expect(sent).toEqual([["shop", { op: "removeDeny", access: "read" }, "tok"]]);
  });

  it("never sends a grant before the dialog is confirmed, and sends it with confirmed then", async () => {
    const { sent, controller, state } = setup();

    controller.askAllow("shop", "buy", "work");
    expect(sent).toEqual([]);
    expect(state.perm.dialog).toEqual({ kind: "allow", id: "shop", tool: "buy", account: "work" });
    controller.closeDialog();
    await controller.confirmDialog();
    expect(sent).toEqual([]);

    controller.askAllow("shop", "buy", "work");
    await controller.confirmDialog();
    expect(sent).toEqual([["shop", { op: "addGrant", tool: "buy", account: "work", confirmed: true }, "tok"]]);
  });

  it("closes the confirmation on screen at once, and still when the change fails", async () => {
    const { controller, state, deps } = setup();
    deps.change.mockRejectedValueOnce(new Error("refused"));
    const shown: (string | undefined)[] = [];
    deps.redraw.mockImplementation(() => shown.push(state.perm.dialog?.kind));

    controller.askAllow("shop", "buy", "work");
    await controller.confirmDialog();

    // The first redraw after the confirm has no dialog, so none is left up with nothing behind it.
    expect(shown).toEqual(["allow", undefined]);
    expect(state.perm.dialog).toBeNull();
    expect(deps.toast).toHaveBeenCalledWith(stringsFor(state).permissions.failed);
    expect(deps.reload).toHaveBeenCalled();
  });

  it("revokes and removes a grant in one click", async () => {
    const { sent, controller } = setup();

    await controller.revoke("shop", "buy", "work");
    await controller.removeGrant("shop", 0);
    await controller.removeGrant("shop", 7);

    expect(sent).toEqual([
      ["shop", { op: "removeGrant", tool: "buy", account: "work" }, "tok"],
      ["shop", { op: "removeGrant", tool: "buy", account: "@primary" }, "tok"],
    ]);
  });

  it("keeps the account chosen for each connector", () => {
    const { state, controller, deps } = setup();

    controller.chooseScope("shop", "work");

    expect(state.perm.scope).toEqual({ shop: "work" });
    expect(deps.redraw).toHaveBeenCalled();
  });

  it("replaces the list with what the server answers, and says so", async () => {
    const answer = module({ permissions: { rules: [{ rule: { tool: "x" }, reopens: [] }] } });
    const { state, deps, controller } = setup();
    deps.change.mockResolvedValueOnce({ modules: [answer] });

    await controller.addDeny("shop", { tool: "x" });

    expect(state.modules).toEqual([answer]);
    expect(deps.toast).toHaveBeenCalledWith("Rules saved");
  });

  it("reloads and says it could not save when the change fails, but only tells of the file when that is why", async () => {
    const { deps, controller } = setup();
    deps.change.mockRejectedValueOnce(new Error("500"));
    await controller.addDeny("shop", { tool: "x" });
    expect(deps.toast).toHaveBeenCalledWith("Could not save. Reloading.");
    expect(deps.reload).toHaveBeenCalledTimes(1);

    deps.refusedAsUnreadable.mockReturnValueOnce(true);
    deps.change.mockRejectedValueOnce(new Error("409"));
    await controller.addDeny("shop", { tool: "y" });
    expect(deps.reload).toHaveBeenCalledTimes(1);
  });
});
