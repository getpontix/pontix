import type { McpApi, McpResult } from "./mcp-api.js";
import { format as fmt, type Strings } from "./i18n.js";
import { catalogEntry } from "./mcp-catalog.js";
import {
  addBody,
  catalogForm,
  editBody,
  editForm,
  groupKeyOf,
  newForm,
  newPicker,
  newRow,
  rowsOfForm,
  toolsBody,
  validateForm,
  type McpEnvRow,
  type McpForm,
  type McpListAnswer,
  type McpPane,
  type McpServerView,
  type McpTestOutcome,
} from "./mcp-types.js";

/**
 * What the MCP servers pane does when somebody acts, apart from the DOM.
 *
 * The decisions are here so each branch is a test: which tool needs a consent
 * dialog, what a save sends, how a refusal reads, when to stop polling a test.
 * `main.ts` only wires the page to it.
 */

export interface McpHost {
  readonly mcp: McpPane;
  token: string | null;
}

export interface McpDeps {
  readonly state: McpHost;
  readonly api: McpApi;
  readonly t: () => Strings;
  readonly toast: (message: string) => void;
  /** Redraws the pane (and the sidebar's count) from the state. */
  readonly redraw: () => void;
  /** Sends this tab to an address: the service's sign-in page. A test hands in a stub. */
  readonly navigate?: (url: string) => void;
  /** Waits between two reads of a running test. A test hands in one that returns at once. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly pollMs?: number;
  /** How many reads of a running test before giving up waiting. */
  readonly maxPolls?: number;
}

/** The fields a form holds, as the page's inputs read them. */
export interface FormFields {
  readonly id?: string;
  /** What a remote server's address input holds. */
  readonly url?: string;
  /** OAuth settings of a remote server's form; absent on the other forms. */
  readonly oauthScope?: string;
  readonly oauthClientId?: string;
  readonly oauthSecret?: string;
  readonly package: string;
  readonly version: string;
  readonly bin: string;
  readonly ack: boolean;
  /** What a catalog form's field inputs hold, by variable name. Absent on the other forms. */
  readonly values?: Readonly<Record<string, string>>;
  readonly rows: readonly { readonly key: number; readonly name: string; readonly kind: "value" | "secret"; readonly value: string; readonly prefix: string }[];
}

/** The words for a refusal the panel's API gave; its own `message` is already safe English, so it only fills the gap for a code with no words here. */
export function refusalText(t: Strings, code: string, message: string): string {
  const m = t.mcp;
  switch (code) {
    case "id_taken_by_connector":
      return m.errCollision;
    case "already_exists":
      return m.errExists;
    case "unknown_field":
      return m.errUnknownField;
    case "no_credential_store":
      return m.errNoStore;
    case "config_unreadable":
      return m.errConfigUnreadable;
    case "connectors_unknown":
      return m.errConnectors;
    case "no_data_dir":
      return m.errNoDataDir;
    case "no_test":
      return m.errNoTest;
    case "bad_secret_name":
      return m.errSecretName;
    case "invalid_server":
      return `${m.errInvalidServer} ${message}`.trim();
    case "network":
      return m.errNetwork;
    case "sign_in_required":
      return m.errSignedOut;
    default:
      return message === "" ? fmt(m.errGeneric, { a: code }) : message;
  }
}

/**
 * How a failed test reads. The codes a remote server's test answers with get
 * words that say what to do; the rest keep the generic line. The panel's own
 * message follows in brackets: it names the header, the secret or the address
 * the redirect pointed at, which the owner needs and no translation can know.
 */
export function testFailureText(t: Strings, error: { readonly code: string; readonly message: string }): string {
  const m = t.mcp;
  const words: Readonly<Record<string, string>> = {
    missing_secret: m.testMissingSecret,
    invalid_header: m.testInvalidHeader,
    upstream_changed: m.testRedirected,
    auth_failed: m.testAuthFailed,
    sign_in_required: m.testSignInRequired,
    store_unwritable: m.testStoreUnwritable,
    timeout: m.testTimeout,
    upstream_unavailable: m.testUnavailable,
    test_failed: m.testCouldNot,
  };
  const known = words[error.code];
  if (known === undefined) return fmt(m.testFailed, { a: error.code, b: error.message });
  return error.message === "" ? known : fmt(m.testFailedDetail, { a: known, b: error.message });
}

/**
 * How a refused sign-in start reads. The codes the panel gives for it get words that say what to
 * do; anything else reads as any other refusal.
 */
export function signInFailureText(t: Strings, code: string, message: string): string {
  const m = t.mcp;
  switch (code) {
    case "oauth_client_needed":
      return m.signInClientNeeded;
    case "oauth_discovery_failed":
      return m.signInDiscoveryFailed;
    case "address_unknown":
      return m.signInAddressUnknown;
    default:
      return refusalText(t, code, message);
  }
}

export interface McpController {
  refresh(): Promise<void>;
  reset(): void;
  toggleEnabled(id: string, on: boolean): Promise<void>;
  /** Opens the short form for a catalog entry, by its id. */
  openCatalog(entryId: string): void;
  /** Presses a catalog category chip, or null for "All". */
  setCategory(category: string | null): void;
  /** Opens the full custom form (the catalog's "Custom (advanced)"). */
  openCustom(): void;
  /** Chooses how a remote server authenticates: its headers, or an OAuth sign-in. */
  setAuth(auth: "headers" | "oauth"): void;
  /** Leave, replace or remove a saved OAuth client secret. */
  setOauthSecret(action: "keep" | "replace" | "clear"): void;
  /** Starts a server's OAuth sign-in and takes this tab to the service's page. */
  signIn(id: string): Promise<void>;
  /** Chooses where a new server runs: the form shows that kind's fields. */
  setTransport(transport: "stdio" | "http"): void;
  openEdit(id: string): void;
  /** Folds or unfolds a card's detail area without discarding the form, test or picker behind it. */
  toggleCard(id: string): void;
  closeForm(): void;
  /** Takes what the inputs hold into the form before it is redrawn. */
  syncForm(fields: FormFields): void;
  /** Adds a blank variable (package server) or header (remote server). */
  addRow(): void;
  setRow(key: number, change: Partial<Pick<McpEnvRow, "action" | "kind">>): void;
  removeNewRow(key: number): void;
  submitForm(): Promise<void>;
  askRemove(id: string): void;
  confirmDialog(): Promise<void>;
  closeDialog(): void;
  startTest(id: string): Promise<void>;
  stopWaiting(id: string): void;
  pin(id: string): Promise<void>;
  setQuery(id: string, query: string): void;
  setReadOnlyOnly(id: string, on: boolean): void;
  toggleTool(id: string, name: string, on: boolean): void;
  setGroupOpen(id: string, key: string, open: boolean): void;
  /** Turns on the read-only tools of a group. A tool that may write is never turned on from here. */
  groupReadOnlyOn(id: string, key: string): void;
  groupAllOff(id: string, key: string): void;
  askConsent(id: string, name: string): void;
  saveTools(id: string): Promise<void>;
}

export function createMcpController(deps: McpDeps): McpController {
  const { state, api } = deps;
  const pane = state.mcp;
  const navigate = deps.navigate ?? ((url: string): void => void (window.location.href = url));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  // Each test wait takes a number; stopping or restarting takes a newer one, and a wait whose number is out of date ends.
  let waits = 0;
  const waiting = new Map<string, number>();
  let generation = 0;

  const put = (view: McpServerView): void => {
    if (pane.list === null) return;
    const known = pane.list.servers.some((server) => server.id === view.id);
    pane.list = { ...pane.list, servers: known ? pane.list.servers.map((server) => (server.id === view.id ? view : server)) : [...pane.list.servers, view] };
  };

  const refresh = async (): Promise<void> => {
    const mine = ++generation;
    const answer: McpResult<McpListAnswer> = await api.list(state.token);
    if (mine !== generation) return;
    pane.list = answer.ok ? answer.value : null;
    pane.failed = !answer.ok;
    deps.redraw();
  };

  const finishTest = (id: string, outcome: McpTestOutcome, runId: string): void => {
    pane.tests[id] = { phase: "done", runId, outcome, pinning: false };
    if (outcome.ok) pane.pickers[id] = newPicker(outcome.tools);
    else delete pane.pickers[id];
  };

  return {
    refresh,

    reset() {
      generation += 1;
      waits += 1;
      waiting.clear();
      pane.list = null;
      pane.failed = false;
      pane.form = null;
      pane.tests = {};
      pane.pickers = {};
      pane.dialog = null;
      pane.busy = [];
      pane.collapsed = [];
    },

    async toggleEnabled(id, on) {
      if (pane.busy.includes(id)) return;
      pane.busy = [...pane.busy, id];
      const result = await api.enable(id, on, state.token);
      pane.busy = pane.busy.filter((busy) => busy !== id);
      if (result.ok) put(result.value.server);
      else deps.toast(refusalText(deps.t(), result.error, result.message));
      deps.redraw();
    },

    openCatalog(entryId) {
      const entry = catalogEntry(entryId);
      if (entry === undefined) return;
      pane.form = catalogForm(entry);
      deps.redraw();
    },

    setCategory(category) {
      pane.category = category;
      deps.redraw();
    },

    openCustom() {
      pane.form = newForm();
      deps.redraw();
    },

    setTransport(transport) {
      const form = pane.form;
      // A saved server's transport is fixed, and a catalog entry is a package.
      if (form === null || form.mode !== "add" || form.catalog !== null || form.transport === transport) return;
      form.transport = transport;
      // What was acknowledged was about the other kind of server.
      form.ack = false;
      form.errors = {};
      form.refusal = null;
      deps.redraw();
    },

    setAuth(auth) {
      const form = pane.form;
      if (form === null || form.transport !== "http" || form.auth === auth) return;
      form.auth = auth;
      form.errors = {};
      form.refusal = null;
      deps.redraw();
    },

    setOauthSecret(action) {
      const form = pane.form;
      if (form === null) return;
      form.oauthSecretAction = action;
      // Changing one's mind about a replacement drops what was typed for it.
      if (action !== "replace") form.oauthSecret = "";
      deps.redraw();
    },

    async signIn(id) {
      if (pane.busy.includes(id)) return;
      pane.busy = [...pane.busy, id];
      deps.redraw();
      const t = deps.t();
      let result: Awaited<ReturnType<typeof api.startOAuth>>;
      try {
        result = await api.startOAuth(id, state.token);
      } catch {
        // A failure the call helper did not turn into an answer: free the card and say so.
        pane.busy = pane.busy.filter((busy) => busy !== id);
        deps.toast(t.mcp.signInFailed);
        deps.redraw();
        return;
      }
      pane.busy = pane.busy.filter((busy) => busy !== id);
      if (!result.ok) {
        deps.toast(signInFailureText(t, result.error, result.message));
        deps.redraw();
        return;
      }
      const url = result.value.authorizationUrl;
      // The address becomes where this tab goes, and a `javascript:` one would run script: only web addresses are followed.
      if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
        deps.toast(t.mcp.signInFailed);
        deps.redraw();
        return;
      }
      deps.redraw();
      navigate(url);
    },

    openEdit(id) {
      const server = pane.list?.servers.find((candidate) => candidate.id === id);
      if (server === undefined) return;
      // Edit on a folded card that is already being edited unfolds it; rebuilding the form would drop what was typed.
      if (pane.form === null || pane.form.mode !== "edit" || pane.form.id !== id) pane.form = editForm(server);
      // An explicit action on the card shows its result.
      pane.collapsed = pane.collapsed.filter((collapsed) => collapsed !== id);
      deps.redraw();
    },

    toggleCard(id) {
      pane.collapsed = pane.collapsed.includes(id) ? pane.collapsed.filter((collapsed) => collapsed !== id) : [...pane.collapsed, id];
      deps.redraw();
    },

    closeForm() {
      pane.form = null;
      deps.redraw();
    },

    syncForm(fields) {
      const form = pane.form;
      if (form === null) return;
      if (fields.id !== undefined) form.id = fields.id;
      if (fields.url !== undefined) form.url = fields.url;
      if (fields.oauthScope !== undefined) form.oauthScope = fields.oauthScope;
      if (fields.oauthClientId !== undefined) form.oauthClientId = fields.oauthClientId;
      if (fields.oauthSecret !== undefined) form.oauthSecret = fields.oauthSecret;
      form.package = fields.package;
      form.version = fields.version;
      form.bin = fields.bin;
      form.ack = fields.ack;
      if (fields.values !== undefined) form.values = { ...form.values, ...fields.values };
      for (const read of fields.rows) {
        const row = [...form.env, ...form.headers].find((candidate) => candidate.key === read.key);
        if (row === undefined) continue;
        // The name of a saved variable is not editable: it is the key of its secret.
        if (row.existing === null) row.name = read.name;
        row.kind = read.kind;
        row.value = read.value;
        row.prefix = read.prefix;
      }
    },

    addRow() {
      if (pane.form === null) return;
      rowsOfForm(pane.form).push(newRow(pane.form));
      deps.redraw();
    },

    setRow(key, change) {
      const row = [...(pane.form?.env ?? []), ...(pane.form?.headers ?? [])].find((candidate) => candidate.key === key);
      if (row === undefined) return;
      if (change.action !== undefined) {
        row.action = change.action;
        // Changing one's mind about a replacement drops what was typed for it.
        if (change.action !== "replace") row.value = "";
      }
      if (change.kind !== undefined) row.kind = change.kind;
      deps.redraw();
    },

    removeNewRow(key) {
      if (pane.form === null) return;
      pane.form.env = pane.form.env.filter((row) => row.key !== key);
      pane.form.headers = pane.form.headers.filter((row) => row.key !== key);
      deps.redraw();
    },

    async submitForm() {
      const form = pane.form;
      if (form === null || form.saving) return;
      form.errors = validateForm(form);
      form.refusal = null;
      if (Object.keys(form.errors).length > 0) {
        deps.redraw();
        return;
      }
      const t = deps.t();
      const body = form.mode === "add" ? addBody(form) : editBody(form);
      if (form.mode === "edit" && Object.keys(body).length === 0) {
        pane.form = null;
        deps.redraw();
        return;
      }
      form.saving = true;
      deps.redraw();
      const result = form.mode === "add" ? await api.add(body, state.token) : await api.edit(form.id, body, state.token);
      form.saving = false;
      // The form may have been closed while the request was in flight; what it did on the server still counts.
      const open = pane.form === form;
      if (!result.ok) {
        if (!open) {
          deps.toast(refusalText(t, result.error, result.message));
          deps.redraw();
          return;
        }
        form.refusal = { code: result.error, message: refusalText(t, result.error, result.message) };
        deps.redraw();
        return;
      }
      put(result.value.server);
      // A test of other bytes says nothing about these.
      if (form.mode === "edit" && ("package" in body || "version" in body || "url" in body || "oauth" in body)) {
        delete pane.tests[form.id];
        delete pane.pickers[form.id];
      }
      if (open) pane.form = null;
      deps.toast(t.mcp.saved);
      deps.redraw();
    },

    askRemove(id) {
      const invalid = pane.list?.invalid.some((entry) => entry.id === id) === true;
      pane.dialog = { kind: "remove", id, invalid };
      deps.redraw();
    },

    async confirmDialog() {
      const dialog = pane.dialog;
      if (dialog === null) return;
      pane.dialog = null;
      if (dialog.kind === "consent") {
        const picker = pane.pickers[dialog.id];
        const tool = picker?.tools.find((candidate) => candidate.name === dialog.tool);
        if (picker !== undefined && tool !== undefined) {
          picker.selected[tool.name] = true;
          // What the owner was just shown, taken from the test: never from anything typed.
          picker.consents[tool.name] = { fingerprint: tool.fingerprint, annotations: tool.annotations };
          picker.failure = null;
        }
        deps.redraw();
        return;
      }
      const t = deps.t();
      const result = await api.remove(dialog.id, state.token);
      if (!result.ok) {
        deps.toast(refusalText(t, result.error, result.message));
        deps.redraw();
        return;
      }
      if (pane.list !== null) {
        pane.list = {
          ...pane.list,
          servers: pane.list.servers.filter((server) => server.id !== dialog.id),
          invalid: pane.list.invalid.filter((entry) => entry.id !== dialog.id),
        };
      }
      waiting.delete(dialog.id);
      delete pane.tests[dialog.id];
      delete pane.pickers[dialog.id];
      pane.collapsed = pane.collapsed.filter((collapsed) => collapsed !== dialog.id);
      if (pane.form?.id === dialog.id) pane.form = null;
      deps.toast(t.mcp.removed);
      deps.redraw();
    },

    closeDialog() {
      pane.dialog = null;
      deps.redraw();
    },

    async startTest(id) {
      const mine = ++waits;
      waiting.set(id, mine);
      pane.tests[id] = { phase: "running", pinning: false };
      pane.collapsed = pane.collapsed.filter((collapsed) => collapsed !== id);
      deps.redraw();
      const started = await api.startTest(id, state.token);
      if (waiting.get(id) !== mine) return;
      if (!started.ok) {
        pane.tests[id] = { phase: "failed", code: started.error, pinning: false };
        deps.redraw();
        return;
      }
      const runId = started.value.runId;
      pane.tests[id] = { phase: "running", runId, pinning: false };
      const every = deps.pollMs ?? 1_500;
      let unreadable = 0;
      for (let poll = 0; poll < (deps.maxPolls ?? 400); poll++) {
        await sleep(every);
        if (waiting.get(id) !== mine) return;
        const answer = await api.testResult(id, state.token);
        if (waiting.get(id) !== mine) return;
        if (!answer.ok) {
          // A moment without an answer is not the end of the test; a few in a row are.
          unreadable += 1;
          if (answer.error !== "network" || unreadable >= 3) {
            pane.tests[id] = { phase: "failed", code: answer.error, runId, pinning: false };
            deps.redraw();
            return;
          }
          continue;
        }
        unreadable = 0;
        if (answer.value.state === "running") continue;
        const { state: _state, runId: finished, ...outcome } = answer.value;
        finishTest(id, outcome as never, finished);
        deps.redraw();
        return;
      }
      pane.tests[id] = { phase: "stopped", runId, pinning: false };
      deps.redraw();
    },

    stopWaiting(id) {
      const current = pane.tests[id];
      if (current === undefined || current.phase !== "running") return;
      waiting.set(id, ++waits);
      pane.tests[id] = { phase: "stopped", ...(current.runId === undefined ? {} : { runId: current.runId }), pinning: false };
      deps.redraw();
    },

    async pin(id) {
      const current = pane.tests[id];
      const outcome = current?.outcome;
      if (current === undefined || outcome === undefined || !outcome.ok || outcome.integrity === undefined || current.pinning) return;
      const integrity = outcome.integrity;
      const t = deps.t();
      pane.tests[id] = { ...current, pinning: true };
      deps.redraw();
      const result = await api.edit(id, { integrity: integrity.observed }, state.token);
      const now = pane.tests[id];
      if (now === undefined) return;
      if (result.ok) {
        put(result.value.server);
        pane.tests[id] = { ...now, pinning: false, outcome: { ...outcome, integrity: { ...integrity, pinned: integrity.observed } } };
        deps.toast(t.mcp.pinned);
      } else {
        pane.tests[id] = { ...now, pinning: false };
        deps.toast(refusalText(t, result.error, result.message));
      }
      deps.redraw();
    },

    setQuery(id, query) {
      const picker = pane.pickers[id];
      if (picker !== undefined) picker.query = query;
    },

    setReadOnlyOnly(id, on) {
      const picker = pane.pickers[id];
      if (picker === undefined) return;
      picker.readOnlyOnly = on;
      deps.redraw();
    },

    toggleTool(id, name, on) {
      const picker = pane.pickers[id];
      const tool = picker?.tools.find((candidate) => candidate.name === name);
      if (picker === undefined || tool === undefined) return;
      picker.failure = null;
      if (!on) {
        picker.selected[name] = false;
        delete picker.consents[name];
        deps.redraw();
        return;
      }
      // Turning a tool back on that is on already (and covered) is not a new decision.
      const unchanged = tool.access === "read-only" || (picker.initial[name] === true && tool.consented);
      if (unchanged) {
        picker.selected[name] = true;
        deps.redraw();
        return;
      }
      pane.dialog = { kind: "consent", id, tool: name };
      deps.redraw();
    },

    setGroupOpen(id, key, open) {
      const picker = pane.pickers[id];
      // While searching, groups with matches are drawn open whatever the owner chose: that is not their choice.
      if (picker === undefined || picker.query.trim() !== "") return;
      if (open) picker.openGroups.add(key);
      else picker.openGroups.delete(key);
    },

    groupReadOnlyOn(id, key) {
      const picker = pane.pickers[id];
      // A save in flight replaces the picker with what was saved: a change now would be lost.
      if (picker === undefined || picker.saving) return;
      picker.failure = null;
      for (const tool of picker.tools) {
        if (groupKeyOf(tool.name) === key && tool.access === "read-only") picker.selected[tool.name] = true;
      }
      deps.redraw();
    },

    groupAllOff(id, key) {
      const picker = pane.pickers[id];
      if (picker === undefined || picker.saving) return;
      picker.failure = null;
      for (const tool of picker.tools) {
        if (groupKeyOf(tool.name) !== key) continue;
        picker.selected[tool.name] = false;
        delete picker.consents[tool.name];
      }
      deps.redraw();
    },

    askConsent(id, name) {
      pane.dialog = { kind: "consent", id, tool: name };
      deps.redraw();
    },

    async saveTools(id) {
      const picker = pane.pickers[id];
      if (picker === undefined || picker.saving) return;
      const body = toolsBody(picker);
      if (Object.keys(body["tools"] as object).length === 0) return;
      const t = deps.t();
      picker.saving = true;
      picker.failure = null;
      deps.redraw();
      const result = await api.saveTools(id, body, state.token);
      if (pane.pickers[id] !== picker) return;
      picker.saving = false;
      if (!result.ok) {
        const retest = result.error === "stale_fingerprint" || result.error === "consent_required" || result.error === "bad_consent";
        picker.failure = { kind: retest ? "retest" : "refused", message: retest ? t.mcp.pickerRetest : refusalText(t, result.error, result.message) };
        deps.redraw();
        return;
      }
      put(result.value.server);
      // What is saved now is what was chosen, and what was confirmed is covered.
      const saved = { ...picker.selected };
      const confirmed = new Set(Object.keys(picker.consents));
      pane.pickers[id] = {
        ...newPicker(picker.tools.map((tool) => ({ ...tool, enabled: saved[tool.name] === true, consented: tool.access === "writes" && saved[tool.name] === true && (tool.consented || confirmed.has(tool.name)) }))),
        query: picker.query,
        readOnlyOnly: picker.readOnlyOnly,
        openGroups: picker.openGroups,
      };
      deps.toast(t.mcp.pickerSaved);
      deps.redraw();
    },
  };
}
