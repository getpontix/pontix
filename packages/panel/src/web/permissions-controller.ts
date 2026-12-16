import type { ModulesAnswer, PermissionRequest } from "./api.js";
import type { PanelModule } from "./contract.js";
import type { Strings } from "./i18n.js";
import { findRule, type DenyRule, type PermissionUi } from "./permissions-model.js";

/**
 * What the permission controls do when somebody acts, apart from the DOM.
 *
 * The decisions are here so each is a test: which press opens a dialog, what a
 * confirmation sends, and that nothing opens a write without the dialog.
 */

export interface PermissionHost {
  modules: readonly PanelModule[];
  token: string | null;
  readonly perm: PermissionUi;
}

export interface PermissionDeps {
  readonly state: PermissionHost;
  readonly change: (id: string, request: PermissionRequest, token: string | null) => Promise<ModulesAnswer>;
  readonly t: () => Strings;
  readonly toast: (message: string) => void;
  readonly redraw: () => void;
  /** Reads everything again from the server, after a change it refused or that failed. */
  readonly reload: () => void;
  /** True when the error was the panel refusing because panel.json cannot be read, and has dealt with it. */
  readonly refusedAsUnreadable: (error: unknown) => boolean;
}

export interface PermissionController {
  chooseScope(id: string, scope: string): void;
  addDeny(id: string, rule: DenyRule): Promise<void>;
  /** Takes a block off; asks first when that would let a write run again. */
  removeDeny(id: string, rule: DenyRule): Promise<void>;
  removeRule(id: string, index: number): Promise<void>;
  /** Opens the dialog. Nothing is saved until `confirmDialog`. */
  askAllow(id: string, tool: string, account: string): void;
  revoke(id: string, tool: string, account: string): Promise<void>;
  removeGrant(id: string, index: number): Promise<void>;
  confirmDialog(): Promise<void>;
  closeDialog(): void;
}

export function createPermissionController(deps: PermissionDeps): PermissionController {
  const { state } = deps;
  const ui = state.perm;

  const send = async (id: string, request: PermissionRequest): Promise<void> => {
    try {
      const answer = await deps.change(id, request, state.token);
      state.modules = answer.modules;
      deps.redraw();
      deps.toast(deps.t().permissions.saved);
    } catch (error) {
      if (deps.refusedAsUnreadable(error)) return;
      deps.toast(deps.t().permissions.failed);
      deps.reload();
    }
  };

  const denyRequest = (op: "addDeny" | "removeDeny", rule: DenyRule): PermissionRequest => ({
    op,
    ...(rule.access === undefined ? {} : { access: rule.access }),
    ...(rule.tool === undefined ? {} : { tool: rule.tool }),
    ...(rule.account === undefined ? {} : { account: rule.account }),
  });

  const module = (id: string): PanelModule | undefined => state.modules.find((candidate) => candidate.id === id);

  const removeDeny = async (id: string, rule: DenyRule): Promise<void> => {
    const found = module(id) === undefined ? undefined : findRule(module(id) as PanelModule, rule);
    // The server worked out what this would let through; a write that a grant
    // or the flag opens is never exposed without saying so first.
    if (found !== undefined && found.reopens.length > 0) {
      ui.dialog = { kind: "reopen", id, rule, tools: found.reopens };
      deps.redraw();
      return;
    }
    await send(id, denyRequest("removeDeny", rule));
  };

  return {
    chooseScope(id, scope) {
      ui.scope[id] = scope;
      deps.redraw();
    },

    addDeny: (id, rule) => send(id, denyRequest("addDeny", rule)),

    removeDeny,

    async removeRule(id, index) {
      const rule = module(id)?.permissions?.rules[index]?.rule;
      if (rule !== undefined) await removeDeny(id, rule);
    },

    askAllow(id, tool, account) {
      ui.dialog = { kind: "allow", id, tool, account };
      deps.redraw();
    },

    revoke: (id, tool, account) => send(id, { op: "removeGrant", tool, account }),

    async removeGrant(id, index) {
      const grant = module(id)?.permissions?.grants[index];
      if (grant !== undefined) await send(id, { op: "removeGrant", tool: grant.tool, account: grant.account });
    },

    async confirmDialog() {
      const dialog = ui.dialog;
      if (dialog === null) return;
      // Closed on screen at once: if the change fails or is refused, no
      // confirmation is left up with nothing behind it.
      ui.dialog = null;
      deps.redraw();
      if (dialog.kind === "allow") {
        // The only request that carries `confirmed`, and only from here.
        await send(dialog.id, { op: "addGrant", tool: dialog.tool, account: dialog.account, confirmed: true });
        return;
      }
      // The warning was the confirmation: this is the same removal, now said.
      await send(dialog.id, denyRequest("removeDeny", dialog.rule));
    },

    closeDialog() {
      ui.dialog = null;
      deps.redraw();
    },
  };
}

