import type { CreateTokenOutcome, RevokeTokenOutcome } from "./api.js";
import type { Strings } from "./i18n.js";
import {
  EXPIRIES,
  buildRequest,
  checkDraft,
  curlExample,
  emptyDraft,
  toggled,
  type Expiry,
  type FormErrorKey,
  type ListErrorKey,
  type TokensAnswer,
  type TokensPane,
} from "./tokens-model.js";

/**
 * What the "API access" controls do when somebody acts, apart from the DOM.
 *
 * The decisions are here so each is a test: what the form refuses before
 * sending, which words a refusal earns, that the secret is held from the
 * answer that carries it until "Done" and not a moment longer, and that a
 * revoke always asks first.
 */

export interface TokensHost {
  token: string | null;
  readonly tokens: TokensPane;
}

export interface TokensDeps {
  readonly state: TokensHost;
  readonly load: () => Promise<TokensAnswer | null>;
  readonly create: (body: unknown, token: string | null) => Promise<CreateTokenOutcome>;
  readonly revoke: (id: string, token: string | null) => Promise<RevokeTokenOutcome>;
  readonly t: () => Strings;
  readonly toast: (message: string) => void;
  readonly redraw: () => void;
  /** Puts the focus on a named control after a redraw: where the next keystroke should land. */
  readonly focus: (key: "create" | "name" | "secret" | "list" | "reach" | "modules" | "error") => void;
  readonly copy: (text: string) => void;
}

export interface TokensController {
  refresh(): Promise<void>;
  openForm(): void;
  cancelForm(): void;
  setName(value: string): void;
  setExpiry(value: string): void;
  setReach(value: string): void;
  setWrites(on: boolean): void;
  toggleModule(id: string): void;
  toggleTool(id: string, tool: string): void;
  toggleAccount(id: string, account: string): void;
  submit(): Promise<void>;
  copySecret(): void;
  copyExample(): void;
  /** The owner has the secret: drop it. */
  done(): void;
  askRevoke(id: string): void;
  confirmRevoke(): Promise<void>;
  closeDialog(): void;
}

/** The words a refused create earns. Anything the page does not know is the plain failure. */
export function createErrorKey(error: string): FormErrorKey {
  switch (error) {
    case "tokens_unreadable":
      return "errUnreadable";
    case "tokens_busy":
      return "errBusy";
    case "unknown_module":
    case "unknown_tool":
    case "unknown_account":
      return "errGone";
    case "bad_name":
      return "errName";
    // No answer at all: the token may well have been made.
    case "unreachable":
      return "errUnknown";
    default:
      return "errGeneric";
  }
}

export function createTokensController(deps: TokensDeps): TokensController {
  const pane = deps.state.tokens;
  /** Only the newest read counts: an older answer arriving late would put back a token already revoked. */
  let reads = 0;

  const modules = () => pane.answer?.modules ?? [];

  const refresh = async (): Promise<void> => {
    const mine = (reads += 1);
    const answer = await deps.load();
    if (mine !== reads) return;
    pane.failed = answer === null;
    if (answer !== null) pane.answer = answer;
    deps.redraw();
  };

  // While a create is on its way the form stays as it was sent: its outcome is
  // about that form, and has to find it open and unchanged.
  const edit = (change: () => void, redraw = true): void => {
    if (pane.creating) return;
    change();
    pane.formError = null;
    if (redraw) deps.redraw();
  };

  return {
    refresh,

    openForm() {
      pane.formOpen = true;
      pane.draft = emptyDraft();
      pane.formError = null;
      deps.redraw();
      deps.focus("name");
    },

    cancelForm() {
      if (pane.creating) return;
      pane.formOpen = false;
      pane.draft = emptyDraft();
      pane.formError = null;
      deps.redraw();
      deps.focus("create");
    },

    // Typing does not redraw: the box being typed in would lose its place.
    setName: (value) => edit(() => (pane.draft.name = value), false),

    setExpiry: (value) => edit(() => (pane.draft.expiry = (EXPIRIES as readonly string[]).includes(value) ? (value as Expiry) : pane.draft.expiry)),

    setReach: (value) =>
      edit(() => {
        if (value === "all" || value === "chosen") pane.draft.reach = value;
      }),

    setWrites: (on) => edit(() => (pane.draft.writes = on)),

    toggleModule: (id) =>
      edit(() => {
        if (pane.draft.modules[id] === undefined) pane.draft.modules[id] = { tools: [], accounts: [] };
        else delete pane.draft.modules[id];
      }),

    toggleTool: (id, tool) =>
      edit(() => {
        const choice = pane.draft.modules[id];
        if (choice !== undefined) pane.draft.modules[id] = { ...choice, tools: toggled(choice.tools, tool) };
      }),

    toggleAccount: (id, account) =>
      edit(() => {
        const choice = pane.draft.modules[id];
        if (choice !== undefined) pane.draft.modules[id] = { ...choice, accounts: toggled(choice.accounts, account) };
      }),

    async submit() {
      if (pane.creating) return;
      const refused = checkDraft(pane.draft, modules());
      if (refused !== null) {
        pane.formError = refused;
        deps.redraw();
        // The keyboard goes to what is wrong, not to the page.
        deps.focus(refused === "errName" ? "name" : refused === "errReach" ? "reach" : "modules");
        return;
      }
      pane.creating = true;
      pane.formError = null;
      deps.redraw();
      const outcome = await deps.create(buildRequest(pane.draft, modules()), deps.state.token);
      pane.creating = false;
      if (!outcome.ok) {
        pane.formError = createErrorKey(outcome.error);
        deps.redraw();
        deps.focus("error");
        // With no answer, what the server holds is the only truth: show it.
        if (pane.formError === "errUnknown") await refresh();
        return;
      }
      // The secret lives in `created` until Done, and nowhere else on the page.
      pane.created = { name: outcome.token.name, secret: outcome.secret };
      // On screen at once, even if reading the list again fails.
      if (pane.answer !== null && !pane.answer.tokens.some((token) => token.id === outcome.token.id)) pane.answer = { ...pane.answer, tokens: [...pane.answer.tokens, outcome.token] };
      pane.formOpen = false;
      pane.draft = emptyDraft();
      deps.redraw();
      deps.focus("secret");
      await refresh();
    },

    copySecret() {
      if (pane.created !== null) deps.copy(pane.created.secret);
    },

    copyExample() {
      if (pane.answer !== null) deps.copy(curlExample(pane.answer.baseUrl));
    },

    done() {
      pane.created = null;
      deps.redraw();
      deps.focus("create");
    },

    askRevoke(id) {
      const row = pane.answer?.tokens.find((token) => token.id === id);
      if (row === undefined) return;
      pane.dialog = { id, name: row.name };
      deps.redraw();
    },

    async confirmRevoke() {
      const dialog = pane.dialog;
      if (dialog === null) return;
      // Closed on screen at once, like the permission dialogs: nothing is left up with nothing behind it.
      pane.dialog = null;
      pane.listError = null;
      deps.redraw();
      const outcome = await deps.revoke(dialog.id, deps.state.token);
      // A revoke that went through is dropped from the list here, so it does not
      // wait for (or depend on) reading the list again.
      if ((outcome.ok || outcome.error === "no_such_token") && pane.answer !== null) {
        pane.answer = { ...pane.answer, tokens: pane.answer.tokens.filter((token) => token.id !== dialog.id) };
      }
      if (outcome.ok) {
        deps.toast(deps.t().tokens.revoked);
      } else if (outcome.error === "no_such_token") {
        // Revoked from the command line in the meantime: the list is what was wrong.
        deps.toast(deps.t().tokens.revokeGone);
      } else {
        const key: ListErrorKey = outcome.error === "tokens_busy" ? "errBusy" : outcome.error === "tokens_unreadable" ? "errUnreadable" : "revokeFailed";
        pane.listError = key;
      }
      await refresh();
      deps.focus("list");
    },

    closeDialog() {
      pane.dialog = null;
      deps.redraw();
      deps.focus("list");
    },
  };
}
