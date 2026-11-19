import {
  SIGNED_OUT,
  checkModule,
  loadAll,
  loadUpdates,
  loginModule,
  saveCredentials,
  signIn,
  SignInError,
  signOut,
  startSignIn,
  switchModule,
  updateModule,
} from "./api.js";
import { applyLocale, el, fillLanguagePicker, openTab, show, toast } from "./dom.js";
import { checkVerdict } from "./format.js";
import { format as fmt, type Strings } from "./i18n.js";
import { asLocale, browserLanguages, pickLocale, readStoredLocale, storeLocale } from "./locale.js";
import { emptyState, stringsFor, type AppState } from "./state.js";
import { activityView } from "./views/activity.js";
import { catalogView } from "./views/catalog.js";
import { modulesView } from "./views/modules.js";
import { navMarkup } from "./views/nav.js";
import type { Section } from "./contract.js";

/**
 * The panel, assembled.
 *
 * This is the only file that holds mutable state and the only one that wires an
 * event to a handler. Everything it calls is a function of its arguments, which
 * is what makes the rest of this directory testable without a browser.
 */
const state: AppState = emptyState(pickLocale(readStoredLocale(), browserLanguages()));

function renderNav(): void {
  el("nav").innerHTML = navMarkup(state);
  for (const button of document.querySelectorAll<HTMLElement>("[data-go]")) {
    button.addEventListener("click", () => {
      state.section = (button.getAttribute("data-go") ?? "modules") as Section;
      renderNav();
      renderView();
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
        : catalogView(state);

  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-save]")) {
    button.addEventListener("click", () => {
      void save(button.getAttribute("data-save") ?? "", button);
    });
  }
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-check]")) {
    button.addEventListener("click", () => {
      void check(button.getAttribute("data-check") ?? "", button);
    });
  }
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-signin]")) {
    button.addEventListener("click", () => {
      void connect(button.getAttribute("data-signin") ?? "", button);
    });
  }
  for (const button of view.querySelectorAll<HTMLButtonElement>("[data-login]")) {
    button.addEventListener("click", () => {
      void login(button.getAttribute("data-login") ?? "", button);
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

  if (state.section === "catalog") {
    for (const button of view.querySelectorAll<HTMLElement>(".cat .act")) {
      button.addEventListener("click", () => {
        const row = button.closest<HTMLElement>(".cat");
        if (row === null) return;
        void toggle(row.getAttribute("data-id") ?? "", button.getAttribute("data-add") === "1");
      });
    }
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
  }
}

function redraw(): void {
  renderNav();
  renderView();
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

/**
 * Sends what was typed, and only that.
 *
 * Empty boxes are left out rather than sent as empty strings: an empty box
 * means "leave what is stored alone", and clearing a stored value is done by
 * saving an empty one deliberately — which is why a box is sent when it has
 * been touched and skipped when it has not.
 */
async function save(id: string, button: HTMLButtonElement): Promise<void> {
  const t = stringsFor(state);
  const values: Record<string, string> = {};
  for (const box of document.querySelectorAll<HTMLInputElement>(`.cred[data-module="${id}"]`)) {
    if (box.dataset["touched"] === "1") values[box.getAttribute("data-field") ?? ""] = box.value;
  }
  if (Object.keys(values).length === 0) return;

  button.disabled = true;
  button.textContent = t.saving;
  try {
    const answer = await saveCredentials(id, values, state.token);
    state.modules = answer.modules;
    if (answer.canStore !== undefined) state.canStore = answer.canStore;
    redraw();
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
async function check(id: string, button: HTMLButtonElement): Promise<void> {
  const t = stringsFor(state);
  const verdict = document.querySelector<HTMLElement>(`[data-verdict="${id}"]`);
  button.disabled = true;
  button.textContent = t.checking;
  if (verdict !== null) {
    verdict.className = "verdict";
    verdict.textContent = "";
  }

  try {
    const result = await checkModule(id, state.token);
    if (verdict !== null) {
      verdict.className = `verdict ${result.ok ? "ok" : "bad"}`;
      verdict.textContent = result.ok ? t.checkOk : `${t.checkFailed} — ${checkVerdict(result, t)}`;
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
async function connect(id: string, button: HTMLButtonElement): Promise<void> {
  const t = stringsFor(state);
  const module = state.modules.find((candidate) => candidate.id === id);
  const note = document.querySelector<HTMLElement>(`[data-signin-note="${id}"]`);
  if (module === undefined || note === null) return;

  button.disabled = true;
  button.textContent = t.signInStarting;
  note.className = "verdict";
  note.textContent = "";

  try {
    const { url } = await startSignIn(id, state.token);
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
 * Runs the CLI browser login on the panel host and waits for it to end.
 *
 * The request blocks for as long as the person takes in the browser, so the
 * button stays disabled and the note says where to look.
 */
async function login(id: string, button: HTMLButtonElement): Promise<void> {
  const t = stringsFor(state);
  const module = state.modules.find((candidate) => candidate.id === id);
  const note = document.querySelector<HTMLElement>(`[data-signin-note="${id}"]`);
  if (module === undefined || note === null) return;

  button.disabled = true;
  button.textContent = t.signInStarting;
  note.className = "verdict";
  note.textContent = t.loginRunning;

  let stored = false;
  try {
    const result = await loginModule(id, state.token);
    if (result.ok) {
      stored = true;
    } else {
      note.className = "verdict bad";
      note.textContent = result.message ?? t.loginFailed;
    }
  } catch {
    note.className = "verdict bad";
    note.textContent = t.loginFailed;
  } finally {
    button.disabled = false;
    button.textContent = fmt(t.signInWith, { a: module.displayName });
  }

  if (!stored) return;
  // Reloaded so the table shows the credential as set; the row the operator
  // was working in is kept open, and the success note is written afterwards
  // because the reload redraws it away.
  const open = new Set(
    [...document.querySelectorAll<HTMLElement>(".row.open")].map((row) => row.getAttribute("data-id")),
  );
  open.add(id);
  await load();
  for (const row of document.querySelectorAll<HTMLElement>(".row")) {
    if (open.has(row.getAttribute("data-id"))) row.classList.add("open");
  }
  const fresh = document.querySelector<HTMLElement>(`[data-signin-note="${id}"]`);
  if (fresh !== null) {
    fresh.className = "verdict ok";
    fresh.textContent = t.loginDone;
  }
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
  if (module === undefined || known?.latest == null || known.command === undefined) return;
  if (!window.confirm(fmt(t.updateConfirm, { a: module.displayName, b: module.version ?? "", c: known.latest, d: known.command }))) {
    return;
  }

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
      note.textContent = `${t.updateFailed} ${result.message}`;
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
  state.modules = result.modules;
  // The new version is installed, so the old verdict no longer applies; the
  // refresh below asks again and the badge goes with it.
  state.updates = { ...state.updates, [id]: { latest: known.latest, updateAvailable: false } };
  redraw();
  for (const row of document.querySelectorAll<HTMLElement>(".row")) {
    if (open.has(row.getAttribute("data-id"))) row.classList.add("open");
  }
  const done = `${fmt(t.updateDone, { a: result.version ?? known.latest })} ${t.updateRestartNow}`;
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
}

async function toggle(id: string, enabled: boolean): Promise<void> {
  const t = stringsFor(state);
  try {
    const answer = await switchModule(id, enabled, state.token);
    state.modules = answer.modules;
    if (answer.canStore !== undefined) state.canStore = answer.canStore;
    redraw();
    toast(fmt(enabled ? t.switchedOn : t.switchedOff, { a: id }));
  } catch {
    toast(t.switchFailed);
    // Reloaded rather than left as it looked: the switch has already moved in
    // the browser, and leaving it showing a state the server never accepted is
    // worse than a flicker.
    void load();
  }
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
    state.modules = loaded.modules;
    state.canStore = loaded.canStore;
    state.activity = loaded.activity;
    state.icons = loaded.icons;
    show("shell");
    redraw();
    void refreshUpdates();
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
  redraw();
  for (const row of document.querySelectorAll<HTMLElement>(".row")) {
    if (open.has(row.getAttribute("data-id"))) row.classList.add("open");
  }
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
    show("gate");
  });
});

fillLanguagePicker(state.locale);
applyLocale(state.locale, stringsFor(state));
void load();
