import {
  SIGNED_OUT,
  addAccount,
  checkModule,
  openBrowserSignIn,
  deleteFile,
  installConnector,
  loadAll,
  loadCatalog,
  loadConnect,
  loadFiles,
  loadModules,
  loadActivity,
  loadUpdates,
  loadPontixUpdate,
  loginModule,
  startHumanCheck,
  pollHumanCheck,
  startInteractiveLogin,
  removeAccount,
  rollbackModule,
  renamePrimary,
  saveCredentials,
  signIn,
  signInAccount,
  setUp,
  loadDoor,
  loadGuide,
  finishGuide,
  ServerUrlRefused,
  SignInError,
  signOut,
  startSignIn,
  setToolConsent,
  changePermissions,
  createToken,
  loadTokens,
  revokeToken,
  switchModule,
  ConfigUnreadableError,
  uninstallModule,
  updateModule,
  uploadFile,
} from "./api.js";
import { announce, applyLocale, el, fillLanguagePicker, openTab, paintGate, paintGuide, patchGuide, readGate, saveBlob, show, toast } from "./dom.js";
import { createGate } from "./gate.js";
import { createGuideController } from "./guide-controller.js";
import { isRunning, reattachRuns, startRun } from "./connect.js";
import { connectSelector } from "./selectors.js";
import { bytes, checkVerdict, layerRefusalText } from "./format.js";
import { format as fmt } from "./i18n.js";
import { fieldLabel } from "./views/modules.js";
import { downloadStored, takePendingDownload } from "./download.js";
import { asLocale, browserLanguages, pickLocale, readStoredLocale, storeLocale } from "./locale.js";
import { emptyState, stringsFor, type AppState } from "./state.js";
import { activityView } from "./views/activity.js";
import { CATALOG_RESULTS_ID, catalogResults, catalogView } from "./views/catalog.js";
import { connectView, partToCopy, urlFor } from "./views/connect.js";
import { createFilesController } from "./files-controller.js";
import { filesView } from "./views/files.js";
import { mcpApi } from "./mcp-api.js";
import { createMcpController, type FormFields } from "./mcp-controller.js";
import { MCP_CATALOG_RESULTS_ID, mcpCatalogResults, mcpDialogMarkup, mcpView, pickerRows } from "./views/mcp.js";
import { updateBarMarkup, updateDialogMarkup, updateSteps, updateVisible } from "./views/pontix-update.js";
import { CLIENTS, PLATFORMS, detectPlatform, type ClientId, type Platform } from "./client-snippets.js";
import { modulesView } from "./views/modules.js";
import { permissionDialogMarkup } from "./views/permissions.js";
import { apiAccessInner, tokenDialogMarkup } from "./views/api-access.js";
import { createTokensController } from "./tokens-controller.js";
import { createPermissionController } from "./permissions-controller.js";
import { navMarkup } from "./views/nav.js";
import type { Section } from "./contract.js";
import { closeLoginView, isLoginViewOpen, openLoginView, routeThroughLoginView, setLoginViewUrl } from "./login-view.js";
import { createHumanCheck } from "./human-check.js";
import { createSessionSignIn, needsBrowserSession } from "./session-sign-in.js";
import { createSignIn, type ButtonView, type NoteView, type Ui } from "./signin.js";

/**
 * The panel, assembled.
 *
 * This is the only file that holds mutable state and the only one that wires an
 * event to a handler. Everything it calls is a function of its arguments, which
 * is what makes the rest of this directory testable without a browser.
 */
const state: AppState = emptyState(pickLocale(readStoredLocale(), browserLanguages()));
state.platform = detectPlatform(navigator as Parameters<typeof detectPlatform>[0]);

function renderNav(): void {
  el("nav").innerHTML = navMarkup(state);
  for (const button of document.querySelectorAll<HTMLElement>("[data-go]")) {
    button.addEventListener("click", () => {
      goTo((button.getAttribute("data-go") ?? "modules") as Section);
    });
  }
}

/**
 * Changes pane. The connection details, token included, are fetched on entering
 * Connect and dropped on leaving it, so the page holds the token only while it
 * is being looked at.
 */
function goTo(section: Section): void {
  if (state.section === "connect" && section !== "connect") forgetConnect();
  state.section = section;
  renderNav();
  renderView();
  if (section === "files") {
    void filesPane.refresh();
    return;
  }
  if (section === "mcp") {
    void mcpPane.refresh();
    return;
  }
  if (section !== "connect") return;
  void tokensPane.refresh();
  void loadConnect().then((answer) => {
    // Left again before the answer came back: do not keep what nobody asked for.
    if (state.section !== "connect") return;
    state.connect = answer;
    if (answer === null) toast(stringsFor(state).connectUnreadable);
    renderView();
  });
}

function forgetConnect(): void {
  state.connect = null;
  state.revealed = false;
}

/** Puts text on the clipboard. It can fail (no permission, or a page that is not a secure context), and the person is told. */
async function copyToClipboard(text: string | undefined, done?: string): Promise<void> {
  const t = stringsFor(state);
  try {
    if (text === undefined) throw new Error("nothing to copy");
    await navigator.clipboard.writeText(text);
    toast(done ?? t.connectCopied);
  } catch {
    toast(t.connectCopyFailed);
  }
}

/** The Files pane's actions. What they decide lives in files-controller.ts; this only gives it the page. */
const filesPane = createFilesController({
  state,
  t: () => stringsFor(state),
  load: loadFiles,
  upload: uploadFile,
  remove: deleteFile,
  confirm: (question) => window.confirm(question),
  toast,
  redraw: () => {
    renderNav();
    if (state.section === "files") renderView();
  },
});

/** The MCP servers pane's actions. What they decide lives in mcp-controller.ts; this only gives it the page. */
const mcpPane = createMcpController({
  state,
  api: mcpApi,
  t: () => stringsFor(state),
  toast,
  redraw: () => {
    // What was typed into the open form is taken into the state before the markup is replaced.
    syncMcpForm();
    renderNav();
    if (state.section === "mcp") renderView();
    renderMcpDialog();
  },
});

/**
 * The permission controls' actions. What they decide lives in permissions-controller.ts.
 * A redraw keeps the connectors that are open and the focus where it was: a
 * button turns into its opposite when pressed, and losing the place would
 * send somebody using a keyboard back to the top of the page.
 */
const permissions = createPermissionController({
  state,
  change: changePermissions,
  t: () => stringsFor(state),
  toast,
  redraw: () => {
    const place = focusKey(document.activeElement);
    redrawKeepingOpen();
    renderMcpDialog();
    // With the dialog up the focus is on it; when it closes it goes back to the button that opened it.
    if (state.perm.dialog === null) restoreFocus(place ?? dialogOpener);
    else if (place !== null) dialogOpener = place;
  },
  reload: () => void load(),
  refusedAsUnreadable: (error) => refusedAsUnreadable(error),
});

/**
 * The API access controls' actions. What they decide lives in tokens-controller.ts.
 * Only that section is redrawn, so the MCP token above it keeps what is revealed.
 */
const tokensPane = createTokensController({
  state,
  load: loadTokens,
  create: createToken,
  revoke: revokeToken,
  t: () => stringsFor(state),
  toast,
  redraw: () => {
    if (state.section === "connect") redrawTokens();
    renderMcpDialog();
  },
  focus: (key) => {
    const target =
      key === "name"
        ? document.querySelector<HTMLElement>("#tkName")
        : key === "reach"
          ? document.querySelector<HTMLElement>("#tkReach")
          : key === "modules"
            ? document.querySelector<HTMLElement>("#tkModules")
            : key === "error"
              ? document.querySelector<HTMLElement>("#tkError")
              : key === "secret"
          ? document.querySelector<HTMLElement>("#tkSecretTitle")
          : key === "create"
            ? (document.querySelector<HTMLElement>("[data-tk-create]") ?? document.querySelector<HTMLElement>("#apiAccessTitle"))
            : document.querySelector<HTMLElement>("#apiAccessTitle");
    target?.focus({ preventScroll: false });
  },
  copy: (text) => void copyToClipboard(text, stringsFor(state).tokens.copied),
});

/** Draws the API access section again, keeping the control that has the focus. */
function redrawTokens(): void {
  const section = document.querySelector<HTMLElement>("#apiAccess");
  if (section === null) return;
  const focused = document.activeElement instanceof HTMLElement ? focusId(document.activeElement) : null;
  section.innerHTML = apiAccessInner(state);
  wireTokens(section);
  if (focused !== null) [...section.querySelectorAll<HTMLElement>("input,select,button,h2,h3,fieldset,p")].find((candidate) => focusId(candidate) === focused)?.focus({ preventScroll: true });
}

/** What identifies a control of the section across a redraw. */
function focusId(element: HTMLElement): string | null {
  if (["tkName", "tkExpiry", "tkSecretTitle", "apiAccessTitle", "tkReach", "tkModules", "tkError"].includes(element.id)) return element.id;
  for (const name of ["data-tk-reach", "data-tk-writes", "data-tk-module", "data-tk-tool", "data-tk-account", "data-tk-revoke", "data-tk-create", "data-tk-retry"]) {
    if (element.hasAttribute(name)) return `${name}:${element.getAttribute(name) ?? ""}:${element.getAttribute("data-tk-name-of") ?? ""}:${element instanceof HTMLInputElement && name === "data-tk-reach" ? element.value : ""}`;
  }
  return null;
}

/** Binds the section's controls. The inputs report to the controller; nothing here decides. */
function wireTokens(section: HTMLElement): void {
  const attr = (element: Element, name: string): string => element.getAttribute(name) ?? "";
  section.querySelector("[data-tk-copy-url]")?.addEventListener("click", () => {
    if (state.tokens.answer !== null) void copyToClipboard(state.tokens.answer.baseUrl);
  });
  section.querySelector("[data-tk-create]")?.addEventListener("click", () => tokensPane.openForm());
  for (const retry of section.querySelectorAll("[data-tk-retry]")) retry.addEventListener("click", () => void tokensPane.refresh());
  section.querySelector("[data-tk-cancel]")?.addEventListener("click", () => tokensPane.cancelForm());
  section.querySelector("[data-tk-done]")?.addEventListener("click", () => tokensPane.done());
  section.querySelector("[data-tk-copy-secret]")?.addEventListener("click", () => tokensPane.copySecret());
  section.querySelector("[data-tk-copy-example]")?.addEventListener("click", () => tokensPane.copyExample());
  for (const button of section.querySelectorAll("[data-tk-revoke]")) {
    button.addEventListener("click", () => tokensPane.askRevoke(attr(button, "data-tk-revoke")));
  }
  const form = section.querySelector<HTMLFormElement>("[data-tk-form]");
  if (form === null) return;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void tokensPane.submit();
  });
  // Escape puts the form away, as it does a dialog.
  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape") tokensPane.cancelForm();
  });
  form.querySelector<HTMLInputElement>("[data-tk-name]")?.addEventListener("input", (event) => tokensPane.setName((event.target as HTMLInputElement).value));
  form.querySelector<HTMLSelectElement>("[data-tk-expiry]")?.addEventListener("change", (event) => tokensPane.setExpiry((event.target as HTMLSelectElement).value));
  form.querySelector<HTMLInputElement>("[data-tk-writes]")?.addEventListener("change", (event) => tokensPane.setWrites((event.target as HTMLInputElement).checked));
  for (const radio of form.querySelectorAll<HTMLInputElement>("[data-tk-reach]")) radio.addEventListener("change", () => tokensPane.setReach(radio.value));
  for (const box of form.querySelectorAll<HTMLInputElement>("[data-tk-module]")) box.addEventListener("change", () => tokensPane.toggleModule(attr(box, "data-tk-module")));
  for (const box of form.querySelectorAll<HTMLInputElement>("[data-tk-tool]")) {
    box.addEventListener("change", () => tokensPane.toggleTool(attr(box, "data-tk-tool"), attr(box, "data-tk-name-of")));
  }
  for (const box of form.querySelectorAll<HTMLInputElement>("[data-tk-account]")) {
    box.addEventListener("change", () => tokensPane.toggleAccount(attr(box, "data-tk-account"), attr(box, "data-tk-name-of")));
  }
}

/**
 * Which control of the permission controls an element is, by what it stands for.
 * Allow and Revoke are one place: pressing one leaves the other where it was.
 */
const PERM_KINDS: Readonly<Record<string, string>> = {
  "data-perm-deny": "deny",
  "data-perm-allow": "grant",
  "data-perm-revoke": "grant",
  "data-perm-remove-rule": "rule",
  "data-perm-remove-grant": "listed-grant",
  // Beside the others in the same cell, so it keeps the focus the same way.
  "data-consent": "consent",
};
const PERM_SELECTOR = ["data-perm-scope", ...Object.keys(PERM_KINDS)].map((name) => `[${name}]`).join(",");

function focusKey(element: Element | null): string | null {
  if (!(element instanceof HTMLElement)) return null;
  if (element.hasAttribute("data-perm-scope")) return `scope:${element.getAttribute("data-perm-scope") ?? ""}`;
  const kind = Object.keys(PERM_KINDS).find((name) => element.hasAttribute(name));
  if (kind === undefined) return null;
  const fields = ["data-consent", "data-module", "data-access", "data-tool", "data-account", "data-perm-remove-rule", "data-perm-remove-grant"];
  return JSON.stringify([PERM_KINDS[kind], ...fields.map((name) => element.getAttribute(name))]);
}

/** Where to put the focus when a dialog closes. */
let dialogOpener: string | null = null;

function restoreFocus(key: string | null): void {
  if (key === null) return;
  dialogOpener = null;
  [...document.querySelectorAll<HTMLElement>(PERM_SELECTOR)].find((candidate) => focusKey(candidate) === key)?.focus({ preventScroll: true });
}

/** Reads the open form's inputs, when the page is showing that form. */
function syncMcpForm(): void {
  const form = state.mcp.form;
  const root = document.querySelector<HTMLElement>("[data-mcp-form]");
  if (form === null || root === null || root.getAttribute("data-mcp-form") !== (form.mode === "add" ? "add" : form.id)) return;
  const input = (name: string): HTMLInputElement | null => root.querySelector<HTMLInputElement>(`[data-mcp-f="${name}"]`);
  const fields: FormFields = {
    ...(input("id") === null ? {} : { id: input("id")?.value ?? "" }),
    ...(input("url") === null ? {} : { url: input("url")?.value ?? "" }),
    ...(input("oauthScope") === null ? {} : { oauthScope: input("oauthScope")?.value ?? "" }),
    ...(input("oauthClientId") === null ? {} : { oauthClientId: input("oauthClientId")?.value ?? "" }),
    ...(input("oauthSecret") === null ? {} : { oauthSecret: input("oauthSecret")?.value ?? "" }),
    package: input("package")?.value ?? form.package,
    version: input("version")?.value ?? form.version,
    bin: input("bin")?.value ?? form.bin,
    ack: root.querySelector<HTMLInputElement>("[data-mcp-ack]")?.checked ?? form.ack,
    ...(form.catalog === null
      ? {}
      : {
          values: Object.fromEntries(
            [...root.querySelectorAll<HTMLInputElement>("[data-mcp-cat]")].map((box) => [box.getAttribute("data-mcp-cat") ?? "", box.value]),
          ),
        }),
    rows: [...root.querySelectorAll<HTMLElement>("[data-env-row]")].flatMap((row) => {
      const key = Number(row.getAttribute("data-env-row"));
      const kind = row.querySelector<HTMLSelectElement>("[data-env-kind]")?.value === "secret" ? ("secret" as const) : ("value" as const);
      const stored = form.env.find((candidate) => candidate.key === key);
      return [
        {
          key,
          name: row.querySelector<HTMLInputElement>("[data-env-name]")?.value ?? stored?.name ?? "",
          kind: row.querySelector("[data-env-kind]") === null ? (stored?.kind ?? kind) : kind,
          value: row.querySelector<HTMLInputElement>("[data-env-value]")?.value ?? stored?.value ?? "",
          prefix: row.querySelector<HTMLInputElement>("[data-env-prefix]")?.value ?? stored?.prefix ?? "",
        },
      ];
    }),
  };
  mcpPane.syncForm(fields);
}

/** The confirm dialog, written only from markup the view escaped. */
function renderMcpDialog(): void {
  const dialog = el("mcpDialog");
  // One dialog element serves both: they are never open together.
  const markup = mcpDialogMarkup(state) || permissionDialogMarkup(state) || tokenDialogMarkup(state);
  dialog.innerHTML = markup;
  dialog.classList.toggle("hidden", markup === "");
  dialog.querySelector("[data-dialog-confirm]")?.addEventListener("click", () => void closeOrConfirmDialog(true));
  dialog.querySelector("[data-dialog-cancel]")?.addEventListener("click", () => void closeOrConfirmDialog(false));
  // The safe choice has the focus, so Enter does not confirm by accident.
  dialog.querySelector<HTMLElement>("[data-dialog-cancel]")?.focus();
}

async function closeOrConfirmDialog(confirm: boolean): Promise<void> {
  if (state.tokens.dialog !== null) {
    if (confirm) await tokensPane.confirmRevoke();
    else tokensPane.closeDialog();
    return;
  }
  if (state.perm.dialog !== null) {
    if (confirm) await permissions.confirmDialog();
    else permissions.closeDialog();
    return;
  }
  if (confirm) await mcpPane.confirmDialog();
  else mcpPane.closeDialog();
}

el("mcpDialog").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) void closeOrConfirmDialog(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && (state.mcp.dialog !== null || state.perm.dialog !== null || state.tokens.dialog !== null)) void closeOrConfirmDialog(false);
});

function wirePickerRows(view: HTMLElement, id: string): void {
  // `toggle` does not bubble, so each group is listened to on its own. The choice is kept so a redraw does not close it.
  for (const group of view.querySelectorAll<HTMLDetailsElement>(`[data-picker-rows="${id}"] details[data-group]`)) {
    group.addEventListener("toggle", () => mcpPane.setGroupOpen(id, group.getAttribute("data-group") ?? "", group.open));
  }
  for (const button of view.querySelectorAll<HTMLElement>(`[data-picker-rows="${id}"] [data-group-on]`)) {
    button.addEventListener("click", () => mcpPane.groupReadOnlyOn(id, button.getAttribute("data-group-on") ?? ""));
  }
  for (const button of view.querySelectorAll<HTMLElement>(`[data-picker-rows="${id}"] [data-group-off]`)) {
    button.addEventListener("click", () => mcpPane.groupAllOff(id, button.getAttribute("data-group-off") ?? ""));
  }
  for (const box of view.querySelectorAll<HTMLInputElement>(`[data-picker-rows="${id}"] [data-tool]`)) {
    box.addEventListener("change", () => mcpPane.toggleTool(id, box.getAttribute("data-tool") ?? "", box.checked));
  }
  for (const button of view.querySelectorAll<HTMLElement>(`[data-picker-rows="${id}"] [data-tool-confirm]`)) {
    button.addEventListener("click", () => mcpPane.askConsent(id, button.getAttribute("data-tool-confirm") ?? ""));
  }
}

/** The handlers of what a keystroke redraws: the chips, the cards' Choose buttons and Custom. */
function wireMcpCatalogResults(root: HTMLElement): void {
  for (const button of root.querySelectorAll<HTMLElement>("[data-mcp-pick]")) {
    button.addEventListener("click", () => mcpPane.openCatalog(button.getAttribute("data-mcp-pick") ?? ""));
  }
  for (const chip of root.querySelectorAll<HTMLElement>("[data-mcp-cat-filter]")) {
    chip.addEventListener("click", () => {
      const value = chip.getAttribute("data-mcp-cat-filter") ?? "";
      mcpPane.setCategory(value === "" ? null : value);
      // The pressed chip was replaced by the redraw, which would drop a keyboard user's place.
      document.querySelector<HTMLElement>(`[data-mcp-cat-filter="${CSS.escape(value)}"]`)?.focus();
    });
  }
  root.querySelector("[data-mcp-custom]")?.addEventListener("click", () => mcpPane.openCustom());
}

function wireMcp(view: HTMLElement): void {
  const attr = (element: Element, name: string): string => element.getAttribute(name) ?? "";
  // The box is drawn once per visit and never replaced, so it keeps its focus and caret while somebody types;
  // a keystroke redraws only the chips and cards below it.
  view.querySelector<HTMLInputElement>("#mcp-catalog-search")?.addEventListener("input", (event) => {
    state.mcp.query = (event.target as HTMLInputElement).value;
    const results = view.querySelector<HTMLElement>(`#${MCP_CATALOG_RESULTS_ID}`);
    if (results === null) return;
    results.innerHTML = mcpCatalogResults(state);
    wireMcpCatalogResults(results);
  });
  const results = view.querySelector<HTMLElement>(`#${MCP_CATALOG_RESULTS_ID}`);
  if (results !== null) wireMcpCatalogResults(results);
  view.querySelector("[data-mcp-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    syncMcpForm();
    void mcpPane.submitForm();
  });
  view.querySelector("[data-mcp-cancel]")?.addEventListener("click", () => mcpPane.closeForm());
  view.querySelector("[data-env-add]")?.addEventListener("click", () => mcpPane.addRow());
  for (const [selector, run] of [
    ["data-env-drop", (key: number) => mcpPane.removeNewRow(key)],
    ["data-env-clear", (key: number) => mcpPane.setRow(key, { action: "clear" })],
    ["data-env-keep", (key: number) => mcpPane.setRow(key, { action: "keep" })],
    ["data-env-replace", (key: number) => mcpPane.setRow(key, { action: "replace" })],
  ] as const) {
    for (const button of view.querySelectorAll<HTMLElement>(`[${selector}]`)) {
      button.addEventListener("click", () => run(Number(attr(button, selector))));
    }
  }
  for (const select of view.querySelectorAll<HTMLSelectElement>("[data-env-kind]")) {
    select.addEventListener("change", () => mcpPane.setRow(Number(attr(select, "data-env-kind")), { kind: select.value === "secret" ? "secret" : "value" }));
  }
  for (const radio of view.querySelectorAll<HTMLInputElement>("[data-mcp-transport]")) {
    radio.addEventListener("change", () => mcpPane.setTransport(radio.value === "http" ? "http" : "stdio"));
  }
  for (const radio of view.querySelectorAll<HTMLInputElement>("[data-mcp-auth]")) {
    radio.addEventListener("change", () => mcpPane.setAuth(radio.value === "oauth" ? "oauth" : "headers"));
  }
  for (const button of view.querySelectorAll<HTMLElement>("[data-oauth-secret]")) {
    button.addEventListener("click", () => {
      const action = attr(button, "data-oauth-secret");
      mcpPane.setOauthSecret(action === "replace" || action === "clear" ? action : "keep");
    });
  }
  for (const button of view.querySelectorAll<HTMLElement>("[data-mcp-signin]")) {
    button.addEventListener("click", () => void mcpPane.signIn(attr(button, "data-mcp-signin")));
  }
  for (const box of view.querySelectorAll<HTMLInputElement>("[data-mcp-enable]")) {
    box.addEventListener("change", () => void mcpPane.toggleEnabled(attr(box, "data-mcp-enable"), box.checked));
  }
  for (const head of view.querySelectorAll<HTMLElement>("[data-mcp-toggle]")) {
    const id = attr(head, "data-mcp-toggle");
    head.addEventListener("click", (event) => {
      if ((event.target as Element).closest(".switch, button, a, input") !== null) return;
      mcpPane.toggleCard(id);
    });
    head.addEventListener("keydown", (event) => {
      if (event.target !== head || (event.key !== "Enter" && event.key !== " ")) return;
      if (event.key === " ") event.preventDefault();
      mcpPane.toggleCard(id);
    });
  }
  for (const button of view.querySelectorAll<HTMLElement>("[data-mcp-edit]")) {
    button.addEventListener("click", () => mcpPane.openEdit(attr(button, "data-mcp-edit")));
  }
  for (const button of view.querySelectorAll<HTMLElement>("[data-mcp-test]")) {
    button.addEventListener("click", () => void mcpPane.startTest(attr(button, "data-mcp-test")));
  }
  for (const button of view.querySelectorAll<HTMLElement>("[data-mcp-remove]")) {
    button.addEventListener("click", () => mcpPane.askRemove(attr(button, "data-mcp-remove")));
  }
  for (const button of view.querySelectorAll<HTMLElement>("[data-test-stop]")) {
    button.addEventListener("click", () => mcpPane.stopWaiting(attr(button, "data-test-stop")));
  }
  for (const button of view.querySelectorAll<HTMLElement>("[data-pin]")) {
    button.addEventListener("click", () => void mcpPane.pin(attr(button, "data-pin")));
  }
  for (const button of view.querySelectorAll<HTMLElement>("[data-tools-save]")) {
    button.addEventListener("click", () => void mcpPane.saveTools(attr(button, "data-tools-save")));
  }
  for (const box of view.querySelectorAll<HTMLInputElement>("[data-tool-readonly]")) {
    box.addEventListener("change", () => mcpPane.setReadOnlyOnly(attr(box, "data-tool-readonly"), box.checked));
  }
  for (const search of view.querySelectorAll<HTMLInputElement>("[data-tool-search]")) {
    const id = attr(search, "data-tool-search");
    search.addEventListener("input", () => {
      mcpPane.setQuery(id, search.value);
      // Only the rows are redrawn: replacing the box would take the focus from the person typing in it.
      const rows = view.querySelector(`[data-picker-rows="${id}"]`);
      if (rows !== null) rows.innerHTML = pickerRows(state, id);
      wirePickerRows(view, id);
    });
  }
  for (const id of Object.keys(state.mcp.pickers)) wirePickerRows(view, id);
}

function wireFiles(view: HTMLElement): void {
  view.querySelector<HTMLSelectElement>("[data-upload-area]")?.addEventListener("change", (event) => {
    state.filesArea = (event.target as HTMLSelectElement).value;
  });
  view.querySelector("[data-upload]")?.addEventListener("click", () => {
    void filesPane.upload(
      view.querySelector<HTMLSelectElement>("[data-upload-area]")?.value ?? "",
      view.querySelector<HTMLInputElement>("[data-upload-file]")?.files?.[0],
    );
  });
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-file-delete]")) {
    button.addEventListener("click", () => {
      void filesPane.remove(
        button.getAttribute("data-file-area") ?? "",
        button.getAttribute("data-file-kind") === "upload" ? "upload" : "stored",
        button.getAttribute("data-file-ref") ?? "",
        button.getAttribute("data-file-name") ?? "",
      );
    });
  }
}

/**
 * Binds the Connect controls inside `view`. `redraw` is what shows a change: the
 * Connect view redraws itself, and the first-run guide redraws its own step, so
 * both use the same controls and the same state.
 */
function wireConnect(view: HTMLElement, redraw: () => void = renderView): void {
  view.querySelector("[data-reveal]")?.addEventListener("click", () => {
    state.revealed = !state.revealed;
    redraw();
  });
  view.querySelector("[data-copy-url]")?.addEventListener("click", () => {
    void copyToClipboard(urlFor(state) ?? undefined);
  });
  view.querySelector("[data-copy-token]")?.addEventListener("click", () => {
    void copyToClipboard(state.connect?.available === true ? state.connect.token : undefined);
  });
  for (const button of view.querySelectorAll<HTMLElement>("[data-client]")) {
    button.addEventListener("click", () => {
      const chosen = button.getAttribute("data-client") as ClientId;
      if (!CLIENTS.includes(chosen)) return;
      state.client = chosen;
      redraw();
    });
  }
  for (const button of view.querySelectorAll<HTMLElement>("[data-platform]")) {
    button.addEventListener("click", () => {
      const chosen = button.getAttribute("data-platform") as Platform;
      if (!PLATFORMS.includes(chosen)) return;
      state.platform = chosen;
      redraw();
    });
  }
  for (const button of view.querySelectorAll<HTMLElement>("[data-copy-part]")) {
    button.addEventListener("click", () => {
      void copyToClipboard(partToCopy(state, Number(button.getAttribute("data-copy-part"))));
    });
  }
}

function renderView(): void {
  const view = el("view");
  view.innerHTML =
    state.section === "modules"
      ? modulesView(state)
      : state.section === "activity"
        ? activityView(state)
        : state.section === "connect"
          ? connectView(state)
          : state.section === "files"
            ? filesView(state)
            : state.section === "mcp"
              ? mcpView(state)
              : catalogView(state);
  // A login running in a row survives the redraw: its state is not in the DOM.
  // Other panes have no rows, and the login keeps running until the operator
  // comes back or presses Cancel.
  if (state.section === "modules") reattachRuns(view, stringsFor(state));

  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-save]")) {
    button.addEventListener("click", () => {
      void save(button.getAttribute("data-save") ?? "", accountOf(button), button);
    });
  }
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-check]")) {
    button.addEventListener("click", () => {
      void check(button.getAttribute("data-check") ?? "", accountOf(button), button);
    });
  }
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-signin]")) {
    button.addEventListener("click", () => {
      void connect(button.getAttribute("data-signin") ?? "", accountOf(button), button);
    });
  }
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-human-check-run]")) {
    button.addEventListener("click", () => {
      void passHumanCheck(button.getAttribute("data-human-check-run") ?? "", button);
    });
  }
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-login]")) {
    button.addEventListener("click", () => {
      void login(button.getAttribute("data-login") ?? "", accountOf(button), button);
    });
  }
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-connect]")) {
    button.addEventListener("click", () => {
      void connectInteractive(button.getAttribute("data-connect") ?? "", accountOf(button), button);
    });
  }
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-add-account]")) {
    button.addEventListener("click", () => {
      void addNamed(button.getAttribute("data-add-account") ?? "", button);
    });
  }
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-rename]")) {
    button.addEventListener("click", () => {
      startRename(button.getAttribute("data-rename") ?? "");
    });
  }
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-rename-save]")) {
    button.addEventListener("click", () => {
      void rename(button.getAttribute("data-rename-save") ?? "");
    });
  }
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-rename-cancel]")) {
    button.addEventListener("click", () => stopRename(button.getAttribute("data-rename-cancel") ?? ""));
  }
  for (const input of view.querySelectorAll<HTMLInputElement>("[data-rename-input]")) {
    const id = input.getAttribute("data-rename-input") ?? "";
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void rename(id);
      } else if (event.key === "Escape") {
        stopRename(id);
      }
    });
  }
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-remove]")) {
    button.addEventListener("click", () => {
      void remove(button.getAttribute("data-remove") ?? "", accountOf(button));
    });
  }
  for (const button of view.querySelectorAll<HTMLAnchorElement>("[data-rollback-run]")) {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      void rollback(button.getAttribute("data-rollback-run") ?? "", button);
    });
  }
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-uninstall-run]")) {
    button.addEventListener("click", () => {
      void uninstall(button.getAttribute("data-uninstall-run") ?? "", button);
    });
  }
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-update-run]")) {
    button.addEventListener("click", () => {
      void update(button.getAttribute("data-update-run") ?? "", button);
    });
  }
  // Touched, not merely present: which boxes travel is decided by whether
  // somebody typed in them. See save().
  for (const box of view.querySelectorAll<HTMLInputElement>(".cred")) {
    box.addEventListener("input", () => {
      box.dataset["touched"] = "1";
    });
  }

  if (state.section === "connect") {
    wireConnect(view);
    const api = document.querySelector<HTMLElement>("#apiAccess");
    if (api !== null) wireTokens(api);
    return;
  }

  if (state.section === "catalog") {
    wireCatalog(view);
    return;
  }
  if (state.section === "files") {
    wireFiles(view);
    return;
  }
  if (state.section === "mcp") {
    wireMcp(view);
    return;
  }
  if (state.section !== "modules") return;

  for (const row of view.querySelectorAll<HTMLElement>(".row")) {
    row.querySelector(".head")?.addEventListener("click", (event) => {
      // A click on the switch is not a click on the row: opening the body
      // every time somebody enables a connector is a jump they did not ask for.
      if ((event.target as HTMLElement | null)?.closest(".switch") !== null) return;
      row.classList.toggle("open");
    });
    row.querySelector<HTMLInputElement>(".switch input")?.addEventListener("change", (event) => {
      const box = event.target as HTMLInputElement;
      void toggle(row.getAttribute("data-id") ?? "", box.checked);
    });
    wirePermissions(row);
    for (const button of row.querySelectorAll<HTMLButtonElement>("button[data-consent]")) {
      button.addEventListener("click", () => {
        void consent(
          button.getAttribute("data-consent") ?? "",
          button.getAttribute("data-tool") ?? "",
          button.getAttribute("data-allow") === "1",
        );
      });
    }
  }
}

/** The permission controls inside one connector's row. */
function wirePermissions(row: HTMLElement): void {
  const attr = (element: Element, name: string): string | undefined => element.getAttribute(name) ?? undefined;
  const ruleOf = (button: Element): { access?: "read" | "write" | "third_party"; tool?: string; account?: string } => {
    const access = attr(button, "data-access");
    const tool = attr(button, "data-tool");
    const account = attr(button, "data-account");
    return {
      ...(access === "read" || access === "write" || access === "third_party" ? { access } : {}),
      ...(tool === undefined ? {} : { tool }),
      ...(account === undefined ? {} : { account }),
    };
  };
  row.querySelector<HTMLSelectElement>("select[data-perm-scope]")?.addEventListener("change", (event) => {
    const select = event.target as HTMLSelectElement;
    permissions.chooseScope(attr(select, "data-perm-scope") ?? "", select.value);
  });
  for (const button of row.querySelectorAll("button[data-perm-deny]")) {
    button.addEventListener("click", () => {
      const id = attr(button, "data-module") ?? "";
      void (attr(button, "data-perm-deny") === "add" ? permissions.addDeny(id, ruleOf(button)) : permissions.removeDeny(id, ruleOf(button)));
    });
  }
  for (const button of row.querySelectorAll("button[data-perm-allow]")) {
    button.addEventListener("click", () => permissions.askAllow(attr(button, "data-module") ?? "", attr(button, "data-tool") ?? "", attr(button, "data-account") ?? ""));
  }
  for (const button of row.querySelectorAll("button[data-perm-revoke]")) {
    button.addEventListener("click", () => void permissions.revoke(attr(button, "data-module") ?? "", attr(button, "data-tool") ?? "", attr(button, "data-account") ?? ""));
  }
  for (const button of row.querySelectorAll("button[data-perm-remove-rule]")) {
    button.addEventListener("click", () => void permissions.removeRule(attr(button, "data-module") ?? "", Number(attr(button, "data-perm-remove-rule"))));
  }
  for (const button of row.querySelectorAll("button[data-perm-remove-grant]")) {
    button.addEventListener("click", () => void permissions.removeGrant(attr(button, "data-module") ?? "", Number(attr(button, "data-perm-remove-grant"))));
  }
}

/**
 * The catalogue's handlers, bound in two halves because they live in two lives.
 *
 * The search box is drawn once per visit and never replaced, so it keeps its
 * focus and caret while somebody types. The chips and tiles are redrawn on every
 * keystroke and chip click, so their handlers are bound again each time.
 */
function wireCatalog(view: HTMLElement): void {
  view.querySelector<HTMLInputElement>("#catalog-search")?.addEventListener("input", (event) => {
    state.catalogQuery = (event.target as HTMLInputElement).value;
    redrawCatalogResults();
  });
  wireCatalogResults(view);
}

function wireCatalogResults(root: HTMLElement): void {
  for (const chip of root.querySelectorAll<HTMLButtonElement>("[data-cat-filter]")) {
    chip.addEventListener("click", () => {
      const value = chip.getAttribute("data-cat-filter") ?? "";
      state.catalogCategory = value === "" ? null : value;
      redrawCatalogResults();
      // The pressed chip was replaced by the redraw, which would drop a keyboard user's place.
      root.querySelector<HTMLButtonElement>(`[data-cat-filter="${CSS.escape(value)}"]`)?.focus();
    });
  }
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-install-run]")) {
    button.addEventListener("click", () => {
      void install(button.getAttribute("data-install-run") ?? "");
    });
  }
  for (const button of root.querySelectorAll<HTMLElement>(".ctile .act")) {
    button.addEventListener("click", () => {
      const tile = button.closest<HTMLElement>(".ctile");
      if (tile === null) return;
      void toggle(tile.getAttribute("data-id") ?? "", button.getAttribute("data-add") === "1");
    });
  }
}

function redrawCatalogResults(): void {
  const results = el(CATALOG_RESULTS_ID);
  results.innerHTML = catalogResults(state);
  wireCatalogResults(results);
}

function redraw(): void {
  renderNav();
  renderView();
  renderPontixUpdate();
}

// Clicking the backdrop closes the dialog. Wired once: the element persists across renders.
el("updateDialog").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) {
    state.pontixOpen = false;
    renderPontixUpdate();
  }
});

const DISMISSED_KEY = "pontix.update.dismissed";

/** The version offer the operator dismissed. Storage can be blocked, and then nothing is remembered. */
function dismissedOffer(): string | null {
  try {
    return localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

/** The bar and, when asked for, the dialog. Both are written only from markup the view escaped. */
function renderPontixUpdate(): void {
  const bar = el("updateBar");
  const dialog = el("updateDialog");
  const visible = updateVisible(state, dismissedOffer());
  bar.innerHTML = updateBarMarkup(state, dismissedOffer());
  bar.classList.toggle("hidden", !visible);
  dialog.innerHTML = visible && state.pontixOpen ? updateDialogMarkup(state) : "";
  dialog.classList.toggle("hidden", !(visible && state.pontixOpen));

  bar.querySelector("[data-pontix-open]")?.addEventListener("click", () => {
    state.pontixOpen = true;
    renderPontixUpdate();
  });
  bar.querySelector("[data-pontix-dismiss]")?.addEventListener("click", () => {
    try {
      if (state.pontix?.key != null) localStorage.setItem(DISMISSED_KEY, state.pontix.key);
    } catch {
      // Not remembered: the bar returns on the next load, which is harmless.
    }
    state.pontixOpen = false;
    renderPontixUpdate();
  });
  dialog.querySelector("[data-pontix-close]")?.addEventListener("click", () => {
    state.pontixOpen = false;
    renderPontixUpdate();
  });
  dialog.querySelector("[data-pontix-copy]")?.addEventListener("click", () => {
    if (state.pontix !== null) void copyToClipboard(updateSteps(state.pontix.install));
  });
}

function setLocale(next: string): void {
  const chosen = asLocale(next);
  // A value the panel does not speak changes nothing. The picker only offers
  // what it has, so this is about anything else that could set it.
  if (chosen === undefined) return;
  state.locale = chosen;
  storeLocale(chosen);
  applyLocale(state.locale, stringsFor(state));
  redraw();
  guidePane.repaint();
}

/** The account a button or box belongs to, as the page drew it. */
function accountOf(element: HTMLElement): string {
  return element.getAttribute("data-account") ?? "";
}

/**
 * What goes over the wire for an account: nothing for the primary, so its
 * requests are the ones they were before accounts existed.
 */
function wireAccount(id: string, account: string): string | undefined {
  const primary = state.modules.find((module) => module.id === id)?.accounts.find((entry) => entry.primary);
  return account === "" || account === primary?.name ? undefined : account;
}

/** Redraws and keeps the connectors that were open open: a refresh must not close what is being worked in. */
function redrawKeepingOpen(extra?: string): void {
  const open = new Set(
    [...document.querySelectorAll<HTMLElement>(".row.open")].map((row) => row.getAttribute("data-id")),
  );
  if (extra !== undefined) open.add(extra);
  redraw();
  for (const row of document.querySelectorAll<HTMLElement>(".row")) {
    if (open.has(row.getAttribute("data-id"))) row.classList.add("open");
  }
}

/** A draft account that now has something stored is an account like any other. */
function dropFulfilledDrafts(): void {
  const drafts: Record<string, readonly string[]> = {};
  for (const [id, names] of Object.entries(state.drafts)) {
    const known = state.modules.find((module) => module.id === id)?.accounts.map((account) => account.name) ?? [];
    const left = names.filter((name) => !known.includes(name));
    if (left.length > 0) drafts[id] = left;
  }
  state.drafts = drafts;
}

/** Why an account change was refused, in the reader's language. */
function accountProblem(error: string): string {
  const t = stringsFor(state);
  return error === "bad_account_name"
    ? t.accountBadName
    : error === "account_exists"
      ? t.accountExists
      : error === "account_is_primary"
        ? t.accountIsPrimary
        : t.accountFailed;
}

/**
 * Names a new account. The server only says whether the name is free: the
 * account exists once a credential is stored for it, so until then the page
 * keeps it as a form.
 */
async function addNamed(id: string, button: HTMLButtonElement): Promise<void> {
  const t = stringsFor(state);
  const box = document.querySelector<HTMLInputElement>(`.newname[data-new-account="${id}"]`);
  const note = document.querySelector<HTMLElement>(`[data-add-note="${id}"]`);
  const name = box?.value.trim() ?? "";
  if (name === "") return;

  button.disabled = true;
  try {
    const answer = await addAccount(id, name, state.token);
    if (!answer.ok) {
      if (note !== null) {
        note.className = "verdict bad";
        note.textContent = accountProblem(answer.error);
      }
      return;
    }
    state.drafts = { ...state.drafts, [id]: [...(state.drafts[id] ?? []).filter((draft) => draft !== name), name] };
    redrawKeepingOpen(id);
    toast(fmt(t.accountReady, { a: name }));
  } catch {
    if (note !== null) {
      note.className = "verdict bad";
      note.textContent = t.accountFailed;
    }
  } finally {
    button.disabled = false;
  }
}

/**
 * Opens the inline rename editor. It is an input in the page rather than
 * the browser prompt dialog because Electron-based browsers do not implement prompt: it
 * returns null without showing anything, so the button would do nothing there.
 */
function startRename(id: string): void {
  state.renaming = id;
  redrawKeepingOpen(id);
  const input = document.querySelector<HTMLInputElement>(`[data-rename-input="${id}"]`);
  input?.focus();
  input?.select();
}

function stopRename(id: string): void {
  state.renaming = null;
  redrawKeepingOpen(id);
}

/** Names the primary account. The one control that changes a label and no secret. */
async function rename(id: string): Promise<void> {
  const t = stringsFor(state);
  const current = state.modules.find((module) => module.id === id)?.accounts.find((account) => account.primary)?.name ?? "";
  const input = document.querySelector<HTMLInputElement>(`[data-rename-input="${id}"]`);
  const name = input?.value.trim() ?? "";
  if (name === "" || name === current) {
    stopRename(id);
    return;
  }

  try {
    const answer = await renamePrimary(id, name, state.token);
    if (!answer.ok) {
      // The editor stays open so the name can be fixed.
      toast(answer.message ?? accountProblem(answer.error));
      return;
    }
    if (answer.modules !== undefined) state.modules = answer.modules;
    state.renaming = null;
    redrawKeepingOpen(id);
    toast(fmt(t.accountRenamed, { a: name }));
  } catch {
    toast(t.accountFailed);
  }
}

/** Forgets an account's stored credentials, or drops a draft that never had any. */
async function remove(id: string, account: string): Promise<void> {
  const t = stringsFor(state);
  const stored = state.modules.find((module) => module.id === id)?.accounts.some((entry) => entry.name === account) === true;
  if (!stored) {
    state.drafts = { ...state.drafts, [id]: (state.drafts[id] ?? []).filter((draft) => draft !== account) };
    redrawKeepingOpen(id);
    return;
  }
  if (!window.confirm(fmt(t.removeConfirm, { a: account }))) return;

  try {
    const answer = await removeAccount(id, account, state.token);
    if (!answer.ok) {
      toast(answer.message ?? accountProblem(answer.error));
      return;
    }
    if (answer.modules !== undefined) state.modules = answer.modules;
    redrawKeepingOpen(id);
    toast(answer.message ?? fmt(t.accountRemoved, { a: account }));
  } catch {
    toast(t.accountFailed);
  }
}

/**
 * Sends what was typed, and only that.
 *
 * Empty boxes are left out rather than sent as empty strings: an empty box
 * means "leave what is stored alone", and clearing a stored value is done by
 * saving an empty one deliberately — which is why a box is sent when it has
 * been touched and skipped when it has not.
 */
async function save(id: string, account: string, button: HTMLButtonElement): Promise<void> {
  const t = stringsFor(state);
  const values: Record<string, string> = {};
  for (const box of document.querySelectorAll<HTMLInputElement>(`.cred[data-module="${id}"][data-account="${account}"]`)) {
    if (box.dataset["touched"] === "1") values[box.getAttribute("data-field") ?? ""] = box.value;
  }
  if (Object.keys(values).length === 0) return;

  button.disabled = true;
  button.textContent = t.saving;
  try {
    const answer = await saveCredentials(id, values, state.token, wireAccount(id, account));
    state.modules = answer.modules;
    if (answer.canStore !== undefined) state.canStore = answer.canStore;
    dropFulfilledDrafts();
    redrawKeepingOpen();
    toast(
      answer.discarded === undefined || answer.discarded.length === 0
        ? t.saved
        : fmt(t.savedDiscarded, { a: answer.discarded.map((name) => fieldLabel(name, t)).join(", ") }),
    );
  } catch (error) {
    button.disabled = false;
    button.textContent = t.saveCredentials;
    // A refused address is said in the person's language, with the rule it broke.
    if (error instanceof ServerUrlRefused) {
      const problems: Readonly<Record<string, string>> = t.serverUrlProblem;
      toast(problems[error.reason] ?? t.serverUrlProblem.generic);
    } else toast(t.saveFailed);
  }
}

/**
 * Logs the connector in and says what happened, in the reader's language.
 *
 * The code is what carries the answer: a rejected password, a missing field, a
 * service having a bad afternoon and a login whose shape changed all look the
 * same from a restart, and each needs a different thing done about it.
 */
async function check(id: string, account: string, button: HTMLButtonElement): Promise<void> {
  const t = stringsFor(state);
  const verdict = document.querySelector<HTMLElement>(`[data-verdict="${id}"][data-account="${account}"]`);
  button.disabled = true;
  button.textContent = t.checking;
  if (verdict !== null) {
    verdict.className = "verdict";
    verdict.textContent = "";
  }

  try {
    let result = await checkModule(id, state.token, wireAccount(id, account));
    const show = (target: HTMLElement | null): void => {
      if (target === null) return;
      target.className = `verdict ${result.ok ? "ok" : "bad"}`;
      target.textContent = result.ok ? t.checkOk : `${t.checkFailed} — ${checkVerdict(result, t)}`;
    };
    const verdictSelector = `[data-verdict="${id}"][data-account="${account}"]`;
    const module = state.modules.find((candidate) => candidate.id === id);
    if (module !== undefined && needsBrowserSession(result, module) && verdict !== null) {
      // No session in the Pontix browser: open it on the site and test again
      // until the owner has signed in. Typed credentials never come here.
      await sessionSignInFlow.run({
        key: `${id}/${account}`,
        displayName: module.displayName,
        t,
        ui: signInUi(verdict, button, verdictSelector, `[data-check="${id}"][data-account="${account}"]`),
        open: () => openBrowserSignIn(id, state.token),
        retest: () => checkModule(id, state.token, wireAccount(id, account)),
        show: (answer) => {
          result = answer;
          show(document.querySelector<HTMLElement>(verdictSelector));
        },
      });
      return;
    }
    show(verdict);
    // A passing check may have confirmed the connector's field names against
    // this account. Redrawing replaces the verdict, so it is written again.
    if (result.confirmation !== undefined) {
      const confirmation = result.confirmation;
      state.modules = state.modules.map((module) => (module.id === id ? { ...module, confirmation } : module));
      redrawKeepingOpen(id);
      show(document.querySelector<HTMLElement>(`[data-verdict="${id}"][data-account="${account}"]`));
    }
    // The capture runs in the background: mark the row now, and let the watch
    // pick up the outcome. The verdict is written again after every redraw.
    if (result.ok && result.confirming === true) {
      state.modules = state.modules.map((module) => (module.id === id ? { ...module, confirming: true as const } : module));
      redrawKeepingOpen(id);
      show(document.querySelector<HTMLElement>(`[data-verdict="${id}"][data-account="${account}"]`));
      watchConfirming(id, () => show(document.querySelector<HTMLElement>(`[data-verdict="${id}"][data-account="${account}"]`)));
    }
  } catch {
    if (verdict !== null) {
      verdict.className = "verdict bad";
      verdict.textContent = t.checkFailed;
    }
  } finally {
    button.disabled = false;
    button.textContent = t.checkNow;
  }
}

/** A note of a row as the sign-in flow writes to it; every text goes in as text, never as markup. */
function noteView(element: HTMLElement): NoteView {
  const link = (href: string, label: string): HTMLAnchorElement => {
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.textContent = label;
    return anchor;
  };
  return {
    text: () => element.textContent ?? "",
    setText: (text) => void (element.textContent = text),
    setTone: (tone) => void (element.className = tone === "plain" ? "verdict" : `verdict ${tone}`),
    appendText: (text) => element.append(text),
    appendLink: (href, label) => element.append(link(href, label)),
    // Built from an address the server already limited to http(s), and checked
    // again by the flow: it ends up in an `href`.
    appendViewLink: (href, label) => {
      const anchor = link(href, label);
      routeThroughLoginView(anchor);
      element.append(anchor);
    },
  };
}

function buttonView(element: HTMLButtonElement): ButtonView {
  return {
    setDisabled: (disabled) => void (element.disabled = disabled),
    setLabel: (label) => void (element.textContent = label),
  };
}

/** The sign-in flow, wired to this page's viewer, tabs, focus and clock. */
const signInFlow = createSignIn({
  viewer: {
    url: () => state.loginViewUrl,
    open: openLoginView,
    close: closeLoginView,
    isOpen: isLoginViewOpen,
  },
  openTab,
  reload: reloadKeepingOpen,
  onFocus: (listener) => {
    window.addEventListener("focus", listener);
    return () => window.removeEventListener("focus", listener);
  },
  setInterval: (callback, ms) => window.setInterval(callback, ms),
  clearInterval: (handle) => window.clearInterval(handle as number | undefined),
});

/** What a row offers the flow, looked up again whenever the flow asks, since a reload redraws it. */
function signInUi(note: HTMLElement, button: HTMLButtonElement, noteSelector: string, buttonSelector?: string): Ui {
  const find = <T extends HTMLElement>(selector: string | undefined): T | null =>
    selector === undefined ? null : document.querySelector<T>(selector);
  return {
    note: noteView(note),
    button: buttonView(button),
    freshNote: () => {
      const fresh = find(noteSelector);
      return fresh === null ? null : noteView(fresh);
    },
    freshButton: () => {
      const fresh = find<HTMLButtonElement>(buttonSelector);
      return fresh === null ? null : buttonView(fresh);
    },
  };
}

const signInNoteSelector = (id: string, account: string): string => `[data-signin-note="${id}"][data-account="${account}"]`;

/**
 * Opens the provider's sign-in page for a connector, and waits for the return.
 *
 * Named apart from `signIn`, which is the panel's own passphrase gate.
 */
async function connect(id: string, account: string, button: HTMLButtonElement): Promise<void> {
  const module = state.modules.find((candidate) => candidate.id === id);
  const note = document.querySelector<HTMLElement>(signInNoteSelector(id, account));
  if (module === undefined || note === null) return;
  await signInFlow.redirect({
    id,
    displayName: module.displayName,
    credentials: module.credentials,
    t: stringsFor(state),
    ui: signInUi(note, button, signInNoteSelector(id, account)),
    start: () => startSignIn(id, state.token, wireAccount(id, account)),
  });
}

/**
 * Runs the CLI browser login on the panel host and waits for it to end.
 *
 * The request blocks for as long as the person takes in the browser, so the
 * button stays disabled and the note says where to look.
 */
async function login(id: string, account: string, button: HTMLButtonElement): Promise<void> {
  const module = state.modules.find((candidate) => candidate.id === id);
  const note = document.querySelector<HTMLElement>(signInNoteSelector(id, account));
  if (module === undefined || note === null) return;
  await signInFlow.cli({
    id,
    displayName: module.displayName,
    t: stringsFor(state),
    ui: signInUi(note, button, signInNoteSelector(id, account)),
    run: () => loginModule(id, state.token, wireAccount(id, account)),
  });
}

/**
 * Reloads what the panel knows so the table shows a credential as set; the row
 * the operator was working in stays open. A note written before this is lost,
 * because the reload redraws the row, so callers write it afterwards.
 */
async function reloadKeepingOpen(id: string): Promise<void> {
  const open = new Set(
    [...document.querySelectorAll<HTMLElement>(".row.open")].map((row) => row.getAttribute("data-id")),
  );
  open.add(id);
  await load();
  for (const row of document.querySelectorAll<HTMLElement>(".row")) {
    if (open.has(row.getAttribute("data-id"))) row.classList.add("open");
  }
}

/**
 * Connects a connector whose login asks questions: the panel runs it and the
 * row shows each step as it comes. See `runSteps`.
 */
async function connectInteractive(id: string, account: string, button: HTMLButtonElement): Promise<void> {
  const t = stringsFor(state);
  const note = document.querySelector<HTMLElement>(connectSelector("note", id, account));
  if (note === null) return;
  const module = state.modules.find((candidate) => candidate.id === id);
  await signInFlow.interactive({
    id,
    displayName: module?.displayName ?? id,
    t,
    ui: signInUi(note, button, connectSelector("note", id, account), connectSelector("button", id, account)),
    browserLogin: module?.browserLogin === true,
    isRunning: () => isRunning(id, account),
    start: () => startInteractiveLogin(id, state.token, wireAccount(id, account), state.locale),
    carry: (session, onDone) => startRun({ id, account, session, token: state.token, t, onDone }),
  });
}

/** The human-check flow, wired to this page's viewer, clock and reload. */
const humanCheckFlow = createHumanCheck({
  viewer: {
    url: () => state.loginViewUrl,
    open: openLoginView,
    close: closeLoginView,
    isOpen: isLoginViewOpen,
  },
  reload: reloadKeepingOpen,
  sleep: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
});

/** The sign-in wait of a connection test with no session, wired to this page's viewer and clock. */
const sessionSignInFlow = createSessionSignIn({
  viewer: {
    url: () => state.loginViewUrl,
    open: openLoginView,
    close: closeLoginView,
    isOpen: isLoginViewOpen,
  },
  sleep: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
});

/**
 * Asks the panel to open the connector's check in the Pontix browser, shows the
 * viewer, and waits for the owner to pass it. Pontix never ticks the box.
 */
async function passHumanCheck(id: string, button: HTMLButtonElement): Promise<void> {
  const module = state.modules.find((candidate) => candidate.id === id);
  const noteSelector = `[data-human-check-note="${id}"]`;
  const note = document.querySelector<HTMLElement>(noteSelector);
  if (module === undefined || note === null) return;
  await humanCheckFlow.run({
    id,
    displayName: module.displayName,
    t: stringsFor(state),
    ui: signInUi(note, button, noteSelector, `[data-human-check-run="${id}"]`),
    start: () => startHumanCheck(id, state.token),
    poll: pollHumanCheck,
  });
}

/**
 * Updates an npm-installed connector after the operator confirms the command.
 *
 * The result is written into the row after the redraw: a refresh replaces the
 * row's markup, and a note left in the old one would vanish with it.
 */
async function update(id: string, button: HTMLButtonElement): Promise<void> {
  const t = stringsFor(state);
  const module = state.modules.find((candidate) => candidate.id === id);
  const known = state.updates[id];
  const inPlace = known?.layer === true;
  if (module === undefined || known?.latest == null || (known.command === undefined && !inPlace)) return;
  const question = inPlace
    ? fmt(t.updateLayerConfirm, { a: module.displayName, b: module.version ?? "", c: known.latest })
    : fmt(t.updateConfirm, { a: module.displayName, b: module.version ?? "", c: known.latest, d: known.command ?? "" });
  if (!window.confirm(question)) return;

  const note = document.querySelector<HTMLElement>(`[data-update-note="${id}"]`);
  button.disabled = true;
  button.textContent = t.updateRunning;
  if (note !== null) {
    note.className = "verdict";
    note.textContent = "";
  }

  let result;
  try {
    result = await updateModule(id, state.token);
  } catch {
    result = { ok: false as const, message: t.updateFailed };
  }

  if (!result.ok) {
    button.disabled = false;
    button.textContent = t.updateButton;
    if (note !== null) {
      note.className = "verdict bad";
      note.textContent = `${t.updateFailed} ${inPlace ? layerRefusalText(t, result.error, result.message) : result.message}`;
      if (result.output !== undefined) {
        const output = document.createElement("pre");
        output.textContent = result.output;
        note.append(output);
      }
    }
    return;
  }

  const open = new Set(
    [...document.querySelectorAll<HTMLElement>(".row.open")].map((row) => row.getAttribute("data-id")),
  );
  if (result.modules !== undefined) state.modules = result.modules;
  // The new version is installed, so the old verdict no longer applies; the
  // refresh below asks again and the badge goes with it.
  state.updates = { ...state.updates, [id]: { latest: known.latest, updateAvailable: false } };
  redraw();
  for (const row of document.querySelectorAll<HTMLElement>(".row")) {
    if (open.has(row.getAttribute("data-id"))) row.classList.add("open");
  }
  const done = inPlace
    ? fmt(t.updateLayerDone, { a: result.version ?? known.latest })
    : `${fmt(t.updateDone, { a: result.version ?? known.latest })} ${t.updateRestartNow}`;
  // In the row as well as a toast: the restart is what the operator must not miss.
  const body = document.querySelector<HTMLElement>(`.row[data-id="${id}"] .body`);
  if (body !== null) {
    const line = document.createElement("p");
    line.className = "verdict ok";
    line.textContent = done;
    body.prepend(line);
  }
  toast(done);
  void refreshUpdates();
  if (inPlace) void settleModules();
}

/**
 * After a live swap, asks for the modules twice more: the running server loads
 * the new adapter within about two seconds, and the row should show the
 * version that is running rather than the one that was asked for.
 */
async function settleModules(): Promise<void> {
  for (const wait of [1500, 1500]) {
    await new Promise<void>((done) => setTimeout(done, wait));
    const modules = await loadModules();
    if (modules === null) break;
    state.modules = modules;
    redrawKeepingOpen();
  }
  void refreshUpdates();
}

/** Returns a layer connector to the one earlier version it keeps, after the operator confirms. */
async function rollback(id: string, link: HTMLAnchorElement): Promise<void> {
  // An anchor has no `disabled`: Enter still activates it while a rollback runs, so the guard is here.
  if (link.getAttribute("aria-disabled") === "true") return;
  const t = stringsFor(state);
  const module = state.modules.find((candidate) => candidate.id === id);
  if (module === undefined) return;
  if (module.previousVersion === undefined) return;
  if (!window.confirm(fmt(t.rollbackConfirm, { a: module.displayName, b: module.previousVersion }))) return;
  const note = document.querySelector<HTMLElement>(`[data-rollback-note="${id}"]`);
  link.setAttribute("aria-disabled", "true");
  link.textContent = t.rollbackRunning;
  let result;
  try {
    result = await rollbackModule(id, state.token);
  } catch {
    result = { ok: false as const, message: t.rollbackFailed };
  }
  if (!result.ok) {
    link.removeAttribute("aria-disabled");
    link.textContent = fmt(t.rollbackLink, { a: module.version ?? "", b: module.previousVersion });
    if (note !== null) {
      note.className = "verdict bad";
      note.textContent = `${t.rollbackFailed} ${layerRefusalText(t, "error" in result ? result.error : undefined, result.message)}`;
    }
    return;
  }
  if (result.modules !== undefined) state.modules = result.modules;
  redrawKeepingOpen();
  toast(t.rollbackDone);
  void settleModules();
}

/** Counts catalogue refreshes after an uninstall, so only the latest one is applied. */
let catalogGeneration = 0;

/**
 * Removes a connector that only the module layer has, after the operator
 * confirms. It is gone from the list and offered again in the catalogue.
 */
async function uninstall(id: string, button: HTMLButtonElement): Promise<void> {
  const t = stringsFor(state);
  const module = state.modules.find((candidate) => candidate.id === id);
  if (module === undefined) return;
  if (!window.confirm(fmt(t.uninstallConfirm, { a: module.displayName }))) return;
  const note = document.querySelector<HTMLElement>(`[data-uninstall-note="${id}"]`);
  button.disabled = true;
  button.textContent = t.uninstallRunning;
  let result;
  try {
    result = await uninstallModule(id, state.token);
  } catch {
    result = { ok: false as const, message: t.uninstallFailed };
  }
  if (!result.ok) {
    button.disabled = false;
    button.textContent = t.uninstallButton;
    if (note !== null) {
      note.className = "verdict bad";
      note.textContent = `${t.uninstallFailed} ${layerRefusalText(t, "error" in result ? result.error : undefined, result.message)}`;
    }
    return;
  }
  state.modules = result.modules ?? state.modules.filter((candidate) => candidate.id !== id);
  state.catalog = state.catalog.map((entry) => (entry.id === id ? { ...entry, installed: false } : entry));
  state.installedNow = state.installedNow.filter((other) => other !== id);
  redrawKeepingOpen();
  toast(t.uninstallDone);
  void settleModules();
  // Installed ones carry no install descriptor, so the row would have nothing to
  // offer: ask the server for the catalogue as it is now, Install button included.
  const generation = (catalogGeneration += 1);
  void loadCatalog().then((catalog) => {
    // An older answer that arrives after a newer request must not overwrite it.
    if (catalog === null || generation !== catalogGeneration) return;
    state.catalog = catalog;
    redrawCatalogIfShown();
  });
}

/**
 * Installs an official connector from the catalogue. The command is already on
 * the row, so there is no confirm step. Progress and failure live in state and
 * are drawn by the view, because the tile is rebuilt whenever somebody types in
 * the search box or presses a chip: a note written into the live element would
 * be lost, and the rebuilt tile would offer Install again mid-install.
 */
async function install(id: string): Promise<void> {
  const t = stringsFor(state);
  if (state.catalogInstalling.includes(id)) return;
  state.catalogInstalling = [...state.catalogInstalling, id];
  const { [id]: _cleared, ...rest } = state.catalogFailures;
  state.catalogFailures = rest;
  redrawCatalogIfShown();

  let result;
  try {
    result = await installConnector(id, state.token);
  } catch {
    result = { ok: false as const, error: "network", message: t.noAnswer };
  }
  state.catalogInstalling = state.catalogInstalling.filter((other) => other !== id);

  if (!result.ok) {
    // The module layer refuses by a code with a sentence of its own; a package
    // manager's failure is its own words.
    const viaLayer = state.catalog.find((entry) => entry.id === id)?.install?.kind === "layer";
    const message = viaLayer ? layerRefusalText(t, result.error, result.message) : (result.message ?? result.error);
    state.catalogFailures = {
      ...state.catalogFailures,
      [id]: { message, ...(result.output === undefined ? {} : { output: result.output }) },
    };
    redrawCatalogIfShown();
    return;
  }

  if (result.live) {
    // The module layer adds it to the running server: no restart to ask for. It
    // is installed now, switched off like any other new connector, and the
    // server takes a couple of seconds to load it.
    if (result.modules !== undefined) state.modules = result.modules;
    state.catalog = state.catalog.map((entry) => (entry.id === id ? { ...entry, installed: true } : entry));
    redraw();
    toast(fmt(t.catalogInstallLive, { a: id }));
    void settleModules();
    return;
  }

  // On disk, not loaded: the row now says to restart rather than offering
  // Install again. Modules are replaced only when the server could re-read them.
  state.installedNow = [...state.installedNow, id];
  if (result.modules !== undefined) state.modules = result.modules;
  redraw();
  toast(`${fmt(t.catalogInstallDone, { a: id })} ${t.updateRestartNow}`);
}

/** Only the results, and only while the catalogue is what is on screen. */
function redrawCatalogIfShown(): void {
  if (state.section === "catalog") redrawCatalogResults();
}

async function toggle(id: string, enabled: boolean): Promise<void> {
  const t = stringsFor(state);
  try {
    const answer = await switchModule(id, enabled, state.token);
    state.modules = answer.modules;
    if (answer.canStore !== undefined) state.canStore = answer.canStore;
    redraw();
    toast(fmt(enabled ? t.switchedOn : t.switchedOff, { a: id }));
  } catch (error) {
    if (refusedAsUnreadable(error)) return;
    toast(t.switchFailed);
    // Reloaded rather than left as it looked: the switch has already moved in
    // the browser, and leaving it showing a state the server never accepted is
    // worse than a flicker.
    void load();
  }
}

/**
 * The panel refused a change because it cannot read its config file. Nothing
 * was written, so the page shows the persistent notice and puts the switch back
 * where the server has it, instead of the generic save failure.
 */
function refusedAsUnreadable(error: unknown): boolean {
  if (!(error instanceof ConfigUnreadableError)) return false;
  state.configUnreadable = error.file;
  redraw();
  void load();
  return true;
}

async function consent(id: string, tool: string, allowed: boolean): Promise<void> {
  const t = stringsFor(state);
  try {
    const answer = await setToolConsent(id, tool, allowed, state.token);
    state.modules = answer.modules;
    // The row stays open and the focus where it was: the button is in the same
    // cell as the other controls, and they are used one after the other.
    const place = focusKey(document.activeElement);
    redrawKeepingOpen();
    restoreFocus(place);
    toast(fmt(allowed ? t.consentSaved : t.consentRevoked, { a: `${id}_${tool}` }));
  } catch (error) {
    if (refusedAsUnreadable(error)) return;
    toast(t.consentFailed);
    void load();
  }
}

/** Every two seconds, for about a minute: a capture is given 60 s, so this outlasts it by a little. */
const CONFIRM_POLL_MS = 2_000;
const CONFIRM_POLL_MAX = 35;
const watching = new Set<string>();

/**
 * Follows a background confirmation until the panel says it ended, then stops.
 * Bounded, so a run the server lost track of cannot keep the page polling for
 * ever; one watch per connector, so a redraw or a second check adds none.
 */
function watchConfirming(id: string, afterRedraw?: () => void): void {
  if (watching.has(id)) return;
  watching.add(id);
  void (async () => {
    try {
      for (let polls = 0; polls < CONFIRM_POLL_MAX; polls += 1) {
        await new Promise((resolve) => setTimeout(resolve, CONFIRM_POLL_MS));
        // One failed refresh (the panel restarting, a dropped connection) is
        // not a reason to stop following, and must never surface as an
        // unhandled rejection: the next poll tries again.
        try {
          await reloadKeepingOpen(id);
        } catch {
          continue;
        }
        afterRedraw?.();
        if (state.modules.find((module) => module.id === id)?.confirming !== true) return;
      }
    } finally {
      watching.delete(id);
    }
  })();
}

const ACTIVITY_REFRESH_MS = 10_000;

/**
 * Keeps the Activity pane current while somebody is looking at it: only on that
 * pane, only in a visible tab. It redraws even when nothing changed, so that
 * "last call 5s ago" does not stand still. A redraw replaces the nodes, so it
 * waits while text is selected, and puts back the scroll position and the
 * keyboard focus, which can only be on the nav: the pane has no inputs.
 */
async function refreshActivity(): Promise<void> {
  if (state.section !== "activity" || document.visibilityState !== "visible") return;
  const answer = await loadActivity();
  if (answer === null || state.section !== "activity") return;
  if (document.getSelection()?.isCollapsed === false) return;
  state.activity = answer;
  const scrolled = window.scrollY;
  const focused = document.activeElement?.getAttribute("data-go");
  renderNav();
  renderView();
  if (focused) document.querySelector<HTMLElement>(`[data-go="${focused}"]`)?.focus({ preventScroll: true });
  window.scrollTo(0, scrolled);
}
window.setInterval(() => void refreshActivity(), ACTIVITY_REFRESH_MS);

/**
 * The first-run guide's actions. What a press does lives in guide-controller.ts;
 * this only gives it the page: where to draw, how to poll, and how to go back to the panel.
 */
const guidePane = createGuideController({
  state,
  t: () => stringsFor(state),
  api: { install: installConnector, enable: (id, token) => switchModule(id, true, token), loadModules, loadConnect, loadGuide, finish: finishGuide },
  paint: (markup, focus) => {
    paintGuide(markup, focus);
    // The Connect controls are bound per draw, like the Connect view's own.
    wireConnect(el("guideBody"), () => guidePane.repaint());
  },
  patch: patchGuide,
  announce,
  every: (ms, tick) => {
    const timer = window.setInterval(tick, ms);
    return () => window.clearInterval(timer);
  },
  visible: () => document.visibilityState === "visible",
  leave: (section) => {
    state.section = section;
    show("shell");
    redraw();
  },
  forgetConnect,
  toast,
  refresh: () => {
    if (state.section === "modules" || state.section === "catalog") redrawKeepingOpen();
  },
});

// One listener for the whole guide: its markup is replaced on every step and
// every poll-free redraw, so nothing is bound to the elements themselves.
el("guide").addEventListener("click", (event) => {
  const target = event.target as Element;
  const on = (name: string): Element | null => target.closest(`[${name}]`);
  if (on("data-guide-skip") !== null || on("data-guide-finish") !== null) void guidePane.leave("modules");
  else if (on("data-guide-catalog") !== null) void guidePane.leave("catalog");
  else if (on("data-guide-install") !== null) void guidePane.install();
  else if (on("data-guide-continue") !== null) void guidePane.toStep2();
  else if (on("data-guide-back") !== null) guidePane.back();
  else {
    const retry = on("data-guide-retry");
    if (retry !== null) void guidePane.retry(retry.getAttribute("data-guide-retry") ?? "");
  }
});
el("guide").addEventListener("change", (event) => {
  const target = event.target as HTMLElement;
  if (target instanceof HTMLInputElement && target.hasAttribute("data-guide-pick")) {
    guidePane.toggle(target.getAttribute("data-guide-pick") ?? "", target.checked);
  } else if (target instanceof HTMLSelectElement && target.id === "guideLang") {
    setLocale(target.value);
  }
});

async function load(): Promise<void> {
  try {
    const loaded = await loadAll();
    if (loaded === SIGNED_OUT) {
      show("gate");
      // Which screen depends on the server's front door, so it is asked again
      // each time: an expired session and a first visit look the same here.
      void gate.show();
      return;
    }
    // Kept rather than overwritten with null: signing in set it a moment ago,
    // and a load that answered without one must not undo that.
    state.token = loaded.token ?? state.token;
    state.catalog = loaded.catalog;
    state.registry = loaded.registry;
    if (loaded.container !== null) state.container = loaded.container;
    state.modules = loaded.modules;
    state.canStore = loaded.canStore;
    state.configUnreadable = loaded.configUnreadable;
    state.pendingInstalls = loaded.pendingInstalls;
    state.loginViewUrl = loaded.loginViewUrl;
    setLoginViewUrl(loaded.loginViewUrl, loaded.loginViewOpenUrl);
    state.activity = loaded.activity;
    state.icons = loaded.icons;
    // Asked before the panel is shown, so a first run lands on the guide and
    // not on a flash of the empty Modules view. Any failure reads as "no guide".
    const guide = await loadGuide();
    if (guide?.pending === true || (guide === null && state.guide.active)) {
      show("guide");
      // Already open: the session expired under it and this is the sign-in after.
      if (state.guide.active) guidePane.repaint();
      else guidePane.open();
    } else {
      // Finished elsewhere (another tab) while this page still had it open.
      if (state.guide.active) guidePane.reset();
      show("shell");
    }
    redraw();
    void refreshUpdates();
    void refreshPontixUpdate();
    // A page opened (or reloaded) while a confirmation runs picks it up.
    for (const module of state.modules) if (module.confirming === true) watchConfirming(module.id);
    void runPendingDownload();
  } catch {
    toast(stringsFor(state).cannotRead);
    // Before the panel has been shown there is nothing else on the page.
    if (!el("gate").classList.contains("hidden")) gate.unreachable();
  }
}

/**
 * A link to a stored file, opened outside the panel, lands here as
 * `#download=<area>/<ref>` (see `download.ts`). Runs once there is a session:
 * from `load`, so a first visit and a visit that had to sign in both end up here.
 * The fragment is cleared before the fetch starts, so neither a reload nor a
 * second `load()` while it is in flight repeats the download.
 */
async function runPendingDownload(): Promise<void> {
  const target = takePendingDownload(
    () => location.hash,
    () => history.replaceState(null, "", location.pathname + location.search),
  );
  if (target === null) return;
  const t = stringsFor(state);
  const result = await downloadStored(target, saveBlob);
  if (result.outcome === "saved") toast(fmt(t.downloadSaved, { a: result.name }));
  else toast(result.outcome === "missing" ? t.downloadMissing : t.downloadFailed);
}

/**
 * Fetches what npm says and redraws once it arrives, with the rows left open
 * as they were: the answer can come seconds after the page, when somebody is
 * already reading a connector.
 */
async function refreshUpdates(): Promise<void> {
  const answer = await loadUpdates();
  if (answer === null) return;
  const open = new Set(
    [...document.querySelectorAll<HTMLElement>(".row.open")].map((row) => row.getAttribute("data-id")),
  );
  state.updates = answer.updates;
  state.container = answer.container;
  state.moduleUpdates = answer.moduleUpdates === true;
  redraw();
  for (const row of document.querySelectorAll<HTMLElement>(".row")) {
    if (open.has(row.getAttribute("data-id"))) row.classList.add("open");
  }
}

/** Asks whether Pontix itself has a newer release; like the connector check, after the page has drawn. */
async function refreshPontixUpdate(): Promise<void> {
  const answer = await loadPontixUpdate();
  if (answer === null) return;
  state.pontix = answer;
  renderPontixUpdate();
}

/**
 * The gate. Which screen it draws (setup, account or passphrase) follows what
 * the server says; the logic is in gate.ts. `signIn` below is the passphrase
 * call, kept apart from the connector sign-ins that share its name.
 */
const gate = createGate({
  t: () => stringsFor(state),
  api: {
    door: loadDoor,
    passphrase: signIn,
    account: signInAccount,
    setUp,
  },
  paint: paintGate,
  read: readGate,
  signedIn: async (token) => {
    state.token = token;
    await load();
  },
  retry: load,
});

el("gate").addEventListener("submit", (event) => {
  // The form never navigates (the page's policy forbids form posts): the same
  // JavaScript call the page always made, with Enter and password managers
  // working because it is a real form.
  event.preventDefault();
  void gate.submit();
});
el("gate").addEventListener("click", (event) => {
  if ((event.target as Element).closest("[data-gate-reveal]") !== null) gate.toggleReveal();
});
el("lang").addEventListener("change", (event) => {
  setLocale((event.target as HTMLSelectElement).value);
});
el("out").addEventListener("click", () => {
  void signOut(state.token).then(() => {
    state.token = null;
    guidePane.reset();
    forgetConnect();
    filesPane.reset();
    mcpPane.reset();
    renderMcpDialog();
    show("gate");
    void gate.show();
  });
});

fillLanguagePicker(state.locale);
applyLocale(state.locale, stringsFor(state));
void load();
