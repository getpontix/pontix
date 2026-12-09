import {
  SIGNED_OUT,
  addAccount,
  checkModule,
  installConnector,
  loadAll,
  loadConnect,
  loadModules,
  loadUpdates,
  loadPontixUpdate,
  loginModule,
  startInteractiveLogin,
  removeAccount,
  rollbackModule,
  renamePrimary,
  saveCredentials,
  signIn,
  SignInError,
  signOut,
  startSignIn,
  setToolConsent,
  switchModule,
  ConfigUnreadableError,
  updateModule,
} from "./api.js";
import { applyLocale, el, fillLanguagePicker, openTab, show, toast } from "./dom.js";
import { isRunning, reattachRuns, startRun } from "./connect.js";
import { connectSelector } from "./selectors.js";
import { checkVerdict, layerRefusalText } from "./format.js";
import { format as fmt, type Strings } from "./i18n.js";
import { asLocale, browserLanguages, pickLocale, readStoredLocale, storeLocale } from "./locale.js";
import { emptyState, stringsFor, type AppState } from "./state.js";
import { activityView } from "./views/activity.js";
import { CATALOG_RESULTS_ID, catalogResults, catalogView } from "./views/catalog.js";
import { connectView, partToCopy, urlFor } from "./views/connect.js";
import { updateBarMarkup, updateDialogMarkup, updateSteps, updateVisible } from "./views/pontix-update.js";
import { CLIENTS, PLATFORMS, detectPlatform, type ClientId, type Platform } from "./client-snippets.js";
import { modulesView } from "./views/modules.js";
import { navMarkup } from "./views/nav.js";
import type { Section } from "./contract.js";
import { closeLoginView, isLoginViewOpen, openLoginView, routeThroughLoginView, setLoginViewUrl } from "./login-view.js";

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
  if (section !== "connect") return;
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
async function copyToClipboard(text: string | undefined): Promise<void> {
  const t = stringsFor(state);
  try {
    if (text === undefined) throw new Error("nothing to copy");
    await navigator.clipboard.writeText(text);
    toast(t.connectCopied);
  } catch {
    toast(t.connectCopyFailed);
  }
}

function wireConnect(view: HTMLElement): void {
  view.querySelector("[data-reveal]")?.addEventListener("click", () => {
    state.revealed = !state.revealed;
    renderView();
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
      renderView();
    });
  }
  for (const button of view.querySelectorAll<HTMLElement>("[data-platform]")) {
    button.addEventListener("click", () => {
      const chosen = button.getAttribute("data-platform") as Platform;
      if (!PLATFORMS.includes(chosen)) return;
      state.platform = chosen;
      renderView();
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
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-rollback-run]")) {
    button.addEventListener("click", () => {
      void rollback(button.getAttribute("data-rollback-run") ?? "", button);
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
    return;
  }

  if (state.section === "catalog") {
    wireCatalog(view);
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
    toast(t.saved);
  } catch {
    button.disabled = false;
    button.textContent = t.saveCredentials;
    toast(t.saveFailed);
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
    const result = await checkModule(id, state.token, wireAccount(id, account));
    const show = (target: HTMLElement | null): void => {
      if (target === null) return;
      target.className = `verdict ${result.ok ? "ok" : "bad"}`;
      target.textContent = result.ok ? t.checkOk : `${t.checkFailed} — ${checkVerdict(result, t)}`;
    };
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

/**
 * The sign-in that is waiting for its owner to come back, if there is one.
 *
 * Held so that starting a second sign-in can take the first one's listener
 * away: each press would otherwise leave another behind, and one return to the
 * page would reload it once per press.
 */
let awaiting: { readonly id: string; readonly listener: () => void } | undefined;

/**
 * Reloads once, the next time this page is looked at again.
 *
 * The sign-in finishes in another tab, which this page cannot see into, and
 * polling for it would keep a timer running for a sign-in somebody may never
 * finish. Coming back is the moment the answer is wanted, so that is when to ask.
 */
function reloadOnReturn(id: string): void {
  if (awaiting !== undefined) window.removeEventListener("focus", awaiting.listener);
  const listener = (): void => {
    window.removeEventListener("focus", listener);
    awaiting = undefined;
    // A reload redraws every row closed, and the row the operator was working in
    // is the one they came back to.
    const open = new Set(
      [...document.querySelectorAll<HTMLElement>(".row.open")].map((row) => row.getAttribute("data-id")),
    );
    open.add(id);
    void load().then(() => {
      for (const row of document.querySelectorAll<HTMLElement>(".row")) {
        if (open.has(row.getAttribute("data-id"))) row.classList.add("open");
      }
    });
  };
  awaiting = { id, listener };
  window.addEventListener("focus", listener);
}

/**
 * Opens the provider's sign-in page for a connector, and waits for the return.
 *
 * Named apart from `signIn`, which is the panel's own passphrase gate.
 */
async function connect(id: string, account: string, button: HTMLButtonElement): Promise<void> {
  const t = stringsFor(state);
  const module = state.modules.find((candidate) => candidate.id === id);
  const note = document.querySelector<HTMLElement>(`[data-signin-note="${id}"][data-account="${account}"]`);
  if (module === undefined || note === null) return;

  button.disabled = true;
  button.textContent = t.signInStarting;
  note.className = "verdict";
  note.textContent = "";

  try {
    const { url } = await startSignIn(id, state.token, wireAccount(id, account));
    if (openTab(url)) {
      // Armed only once a tab actually opened, and nothing is missed by
      // waiting: `openTab` is synchronous, so no event can reach this page
      // between it returning and this line. Arming it unconditionally cost the
      // blocked case its only way out — coming back to this page for any
      // reason would run `load()`, redraw the row, and take the fallback link
      // below with it, with the listener already spent.
      reloadOnReturn(id);
      note.textContent = fmt(t.signInOpened, { a: module.displayName });
    } else {
      // The request came after an await, which is exactly when a popup blocker
      // acts. Doing nothing would look like a button that does not work.
      note.textContent = `${t.signInBlocked} `;
      const link = document.createElement("a");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = fmt(t.signInOpenLink, { a: module.displayName });
      note.append(link);
    }
  } catch (error) {
    note.className = "verdict bad";
    if (error instanceof SignInError && error.error === "client_id_missing") {
      // The table names variables, not fields, so that is the name the operator
      // can find on the page.
      const env = module.credentials.find((field) => field.name === error.field)?.env;
      note.textContent = fmt(t.signInClientMissing, { a: env ?? error.field ?? "" });
    } else {
      note.textContent = t.signInFailed;
    }
  } finally {
    button.disabled = false;
    button.textContent = fmt(t.signInWith, { a: module.displayName });
  }
}

/**
 * A link to the browser a sign-in runs in, when it is not on this machine's own
 * screen (the Docker sidecar). Built with DOM APIs from an address the server
 * already limited to http(s); the check here is the second line, since it ends
 * up in an `href`.
 */
function appendViewLink(into: HTMLElement, t: Strings): void {
  const url = state.loginViewUrl;
  if (url === null || !/^https?:\/\//i.test(url)) return;
  if (into.textContent !== "") into.append(" ");
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = t.loginViewOpen;
  routeThroughLoginView(link);
  into.append(link);
}

/**
 * Runs the CLI browser login on the panel host and waits for it to end.
 *
 * The request blocks for as long as the person takes in the browser, so the
 * button stays disabled and the note says where to look.
 */
async function login(id: string, account: string, button: HTMLButtonElement): Promise<void> {
  const t = stringsFor(state);
  const module = state.modules.find((candidate) => candidate.id === id);
  const note = document.querySelector<HTMLElement>(`[data-signin-note="${id}"][data-account="${account}"]`);
  if (module === undefined || note === null) return;

  button.disabled = true;
  button.textContent = t.signInStarting;
  note.className = "verdict";
  note.textContent = t.loginRunning;
  // Opened here, before the first await, while the click still counts as the
  // operator's gesture: later, a popup blocker would stop it.
  if (state.loginViewUrl !== null && /^https?:\/\//i.test(state.loginViewUrl)) openLoginView(state.loginViewUrl);
  // A link next to a window that is already open is one step too many. It
  // appears only when there is no window: blocked now, or closed before the
  // sign-in ended, which would otherwise leave the operator waiting it out.
  let linked = false;
  const offerLink = (): void => {
    if (linked || isLoginViewOpen()) return;
    linked = true;
    appendViewLink(note, t);
  };
  if (isLoginViewOpen()) note.textContent = t.loginWindowOpen;
  offerLink();
  const watch = state.loginViewUrl === null ? undefined : window.setInterval(offerLink, 1000);

  let stored = false;
  try {
    const result = await loginModule(id, state.token, wireAccount(id, account));
    if (result.ok) {
      stored = true;
    } else {
      note.className = "verdict bad";
      note.textContent = result.message ?? t.loginFailed;
    }
  } catch (error) {
    note.className = "verdict bad";
    // login_in_progress (409): an earlier sign-in for this account is still waiting, often from
    // before a page reload. It is not a failure, and its browser view is
    // exactly where the operator should go, so keep the link and the view.
    if (error instanceof SignInError && error.error === "login_in_progress") {
      note.textContent = t.loginBusy;
      appendViewLink(note, t);
      return;
    }
    note.textContent = t.loginFailed;
  } finally {
    window.clearInterval(watch);
    button.disabled = false;
    button.textContent = fmt(t.signInWith, { a: module.displayName });
  }
  // The sign-in browser is done, so its view has nothing left to show.
  closeLoginView();

  if (!stored) return;
  await reloadKeepingOpen(id);
  const fresh = document.querySelector<HTMLElement>(`[data-signin-note="${id}"][data-account="${account}"]`);
  if (fresh !== null) {
    fresh.className = "verdict ok";
    fresh.textContent = t.loginDone;
  }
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

  // A redraw gives this account a fresh button; a second press must not start another.
  if (isRunning(id, account)) return;
  button.disabled = true;
  note.className = "verdict";
  note.textContent = t.connectStarting;
  // A sign-in that runs in the browser opens it with this click, before the
  // first await, while a popup blocker still counts it as the operator's own.
  const inBrowser =
    state.modules.find((module) => module.id === id)?.browserLogin === true &&
    state.loginViewUrl !== null &&
    /^https?:\/\//i.test(state.loginViewUrl);
  if (inBrowser && state.loginViewUrl !== null) openLoginView(state.loginViewUrl);
  let session: string;
  try {
    session = (await startInteractiveLogin(id, state.token, wireAccount(id, account), state.locale)).session;
  } catch (error) {
    if (error instanceof SignInError && error.error === "login_in_progress" && error.session !== undefined) {
      // This panel session started it and the page lost track (a reload, a
      // dropped connection): pick it up rather than make the operator wait out
      // its timeout. Another session's login names no id, and says busy below.
      session = error.session;
    } else {
      note.className = "verdict bad";
      note.textContent = error instanceof SignInError && error.error === "login_in_progress" ? t.connectBusy : t.connectFailed;
      // Nothing started, so the window opened for it has nothing to show.
      if (inBrowser) closeLoginView();
      button.disabled = false;
      return;
    }
  }
  note.textContent = "";
  // The link only when there is no window to look at: blocked, or closed
  // before the sign-in ended. A QR or code login never needs the browser.
  let watch: number | undefined;
  if (inBrowser) {
    let linked = false;
    const offerLink = (): void => {
      if (linked || isLoginViewOpen()) return;
      linked = true;
      const current = document.querySelector<HTMLElement>(connectSelector("note", id, account));
      if (current === null) return;
      current.textContent = `${t.loginViewHint} `;
      appendViewLink(current, t);
    };
    if (isLoginViewOpen()) note.textContent = t.loginWindowOpen;
    offerLink();
    watch = window.setInterval(offerLink, 1000);
  }
  startRun({
    id,
    account,
    session,
    token: state.token,
    t,
    // Looked up now, not captured: the row has most likely been redrawn since.
    onDone: (ok, message, cancelled) => {
      window.clearInterval(watch);
      closeLoginView();
      const noteNow = document.querySelector<HTMLElement>(connectSelector("note", id, account));
      const buttonNow = document.querySelector<HTMLButtonElement>(connectSelector("button", id, account));
      if (buttonNow !== null) buttonNow.disabled = false;
      // Cancelled: the step view is closed and the row is as it was.
      if (cancelled) return;
      if (!ok) {
        if (noteNow !== null) {
          noteNow.className = "verdict bad";
          noteNow.textContent = message === "" ? t.connectFailed : message;
        }
        return;
      }
      void reloadKeepingOpen(id).then(() => {
        const fresh = document.querySelector<HTMLElement>(connectSelector("note", id, account));
        if (fresh === null) return;
        fresh.className = "verdict ok";
        fresh.textContent = t.connectDone;
      });
    },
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

/** Returns a layer connector to the copy baked into the image, after the operator confirms. */
async function rollback(id: string, button: HTMLButtonElement): Promise<void> {
  const t = stringsFor(state);
  const module = state.modules.find((candidate) => candidate.id === id);
  if (module === undefined) return;
  if (!window.confirm(fmt(t.rollbackConfirm, { a: module.displayName }))) return;
  const note = document.querySelector<HTMLElement>(`[data-rollback-note="${id}"]`);
  button.disabled = true;
  button.textContent = t.rollbackRunning;
  let result;
  try {
    result = await rollbackModule(id, state.token);
  } catch {
    result = { ok: false as const, message: t.rollbackFailed };
  }
  if (!result.ok) {
    button.disabled = false;
    button.textContent = t.rollbackButton;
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
    state.catalogFailures = {
      ...state.catalogFailures,
      [id]: { message: result.message ?? result.error, ...(result.output === undefined ? {} : { output: result.output }) },
    };
    redrawCatalogIfShown();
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
    redraw();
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

async function load(): Promise<void> {
  try {
    const loaded = await loadAll();
    if (loaded === SIGNED_OUT) {
      show("gate");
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
    state.loginViewUrl = loaded.loginViewUrl;
    setLoginViewUrl(loaded.loginViewUrl, loaded.loginViewOpenUrl);
    state.activity = loaded.activity;
    state.icons = loaded.icons;
    show("shell");
    redraw();
    void refreshUpdates();
    void refreshPontixUpdate();
    // A page opened (or reloaded) while a confirmation runs picks it up.
    for (const module of state.modules) if (module.confirming === true) watchConfirming(module.id);
  } catch {
    toast(stringsFor(state).cannotRead);
  }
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

async function enter(): Promise<void> {
  const box = el("pass") as HTMLInputElement;
  try {
    const token = await signIn(box.value);
    if (token === null) {
      el("gateNote").textContent = stringsFor(state).passphraseRejected;
      return;
    }
    state.token = token;
    box.value = "";
    await load();
  } catch {
    toast(stringsFor(state).noAnswer);
  }
}

el("enter").addEventListener("click", () => void enter());
el("pass").addEventListener("keydown", (event) => {
  if ((event as KeyboardEvent).key === "Enter") el("enter").click();
});
el("lang").addEventListener("change", (event) => {
  setLocale((event.target as HTMLSelectElement).value);
});
el("out").addEventListener("click", () => {
  void signOut(state.token).then(() => {
    state.token = null;
    forgetConnect();
    show("gate");
  });
});

fillLanguagePicker(state.locale);
applyLocale(state.locale, stringsFor(state));
void load();
