import {
  SIGNED_OUT,
  checkModule,
  loadAll,
  saveCredentials,
  signIn,
  signOut,
  switchModule,
} from "./api.js";
import { applyLocale, el, fillLanguagePicker, show, toast } from "./dom.js";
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
      verdict.textContent = result.ok ? t.checkOk : `${t.checkFailed} — ${why(result.code, t)}`;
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

/** The taxonomy's code, said in words. Anything unmapped falls back rather than blanking. */
function why(code: string | undefined, t: Strings): string {
  const known = t.checkWhy as Readonly<Record<string, string>>;
  return (code === undefined ? undefined : known[code]) ?? t.checkWhy.other;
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
  } catch {
    toast(stringsFor(state).cannotRead);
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
