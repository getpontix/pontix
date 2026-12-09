import { esc } from "./format.js";
import { LOCALES, STRINGS, type Locale, type Strings } from "./i18n.js";

/**
 * The only module that touches the document.
 *
 * Everything else builds strings and returns them. Keeping the DOM in one file
 * is what lets the views be called from a test with no browser and no stub
 * `document` at all.
 */

/**
 * An element the page's own markup guarantees.
 *
 * Throws rather than returning null: every id here is written in the document
 * template two files away, so an absent one is a typo in this repository, and a
 * named error beats `Cannot set properties of null` in a console the operator
 * will never open.
 */
function el(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`the page has no #${id}`);
  return found;
}

/** Puts text somewhere the page guarantees. */
function say(id: string, value: string): void {
  el(id).textContent = value;
}

/** Everything outside the two rendered panes. */
export function applyLocale(locale: Locale, t: Strings): void {
  document.documentElement.lang = locale;
  document.title = t.title;
  say("signInTitle", t.signIn);
  say("signInWhy", t.signInWhy);
  say("passLabel", t.passphrase);
  say("enter", t.unlock);
  say("gateNote", t.passphraseHint);
  say("credsNote", t.credentialsNote);
  say("out", t.signOut);
  say("langLabel", t.language);
  say("licenceLabel", t.licence);
  // Present only when the operator configured a source URL, so it is asked for
  // rather than assumed.
  const source = document.getElementById("sourceLink");
  if (source !== null) source.textContent = t.source;
}

/** The language picker, in each language's own name for itself. */
export function fillLanguagePicker(locale: Locale): void {
  el("lang").innerHTML = LOCALES.map(
    (code) =>
      `<option value="${code}"${code === locale ? " selected" : ""}>` +
      `${esc(STRINGS[code].nativeName)}</option>`,
  ).join("");
}

/** Which of the two top-level screens is showing. */
export function show(which: "gate" | "shell"): void {
  el("gate").classList.toggle("hidden", which !== "gate");
  el("shell").classList.toggle("hidden", which !== "shell");
  // The update bar belongs to the signed-in page only.
  if (which === "gate") {
    el("updateBar").classList.add("hidden");
    el("updateDialog").classList.add("hidden");
  }
}

/**
 * Opens an address in a new tab, and says whether the browser allowed it.
 *
 * `noopener` would be the obvious way to keep the new page from reaching back
 * here, and it cannot be used: with it `window.open` returns null whether or not
 * a tab opened, which is indistinguishable from a popup blocker and would show
 * every successful sign-in as blocked. Severing the link afterwards gives the
 * same protection and keeps the return value meaningful.
 */
export function openTab(url: string): boolean {
  const opened = window.open(url, "_blank");
  if (opened === null) return false;
  opened.opener = null;
  return true;
}

let fading: ReturnType<typeof setTimeout> | undefined;

/** A short message at the bottom of the page. */
export function toast(message: string): void {
  const box = el("toast");
  box.textContent = message;
  box.classList.add("show");
  // Cleared first, so a second message does not inherit the first one's
  // remaining time and vanish early.
  if (fading !== undefined) clearTimeout(fading);
  fading = setTimeout(() => box.classList.remove("show"), 2400);
}

export { el };

/** Saves a fetched file: a temporary link, clicked once and removed. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  // After the click has been handled; revoking at once can cancel the save.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
