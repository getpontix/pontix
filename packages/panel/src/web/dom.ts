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
  say("credsNote", t.credentialsNote);
  say("out", t.signOut);
  say("langLabel", t.language);
  say("licenceLabel", t.licence);
  // Present only when the operator configured a source URL, so it is asked for
  // rather than assumed.
  const source = document.getElementById("sourceLink");
  if (source !== null) source.textContent = t.source;
}

/**
 * Draws the gate's contents. The focus is put on `focus`; with none, it stays
 * where it was (by id), so a redraw while somebody types in a box does not take
 * the box away from them.
 */
export function paintGate(markup: string, focus: string | null): void {
  const body = el("gateBody");
  const before = body.contains(document.activeElement) ? document.activeElement?.id : undefined;
  body.innerHTML = markup;
  const target = document.getElementById(focus ?? before ?? "");
  if (target === null || (target as HTMLButtonElement).disabled === true) return;
  target.focus();
  if (target instanceof HTMLInputElement && target.type !== "submit") {
    const end = target.value.length;
    target.setSelectionRange(end, end);
  }
}

/** What the gate's boxes hold, or null when none is drawn. A box the screen does not have reads as empty. */
export function readGate(): { code: string; username: string; password: string; repeat: string } | null {
  // Drawn by gate.ts, not part of the document, so it is not looked up by id.
  if (document.querySelector("#gateForm") === null) return null;
  const value = (id: string): string => (document.getElementById(id) as HTMLInputElement | null)?.value ?? "";
  return {
    code: value("gate-code"),
    username: value("gate-username"),
    // The passphrase screen has one box, with its own id.
    password: value("gate-password") || value("pass"),
    repeat: value("gate-repeat"),
  };
}

/** The language picker, in each language's own name for itself. */
export function fillLanguagePicker(locale: Locale): void {
  el("lang").innerHTML = LOCALES.map(
    (code) =>
      `<option value="${code}"${code === locale ? " selected" : ""}>` +
      `${esc(STRINGS[code].nativeName)}</option>`,
  ).join("");
}

/** Which of the top-level screens is showing. */
export function show(which: "gate" | "shell" | "guide"): void {
  el("gate").classList.toggle("hidden", which !== "gate");
  el("shell").classList.toggle("hidden", which !== "shell");
  el("guide").classList.toggle("hidden", which !== "guide");
  // The update bar belongs to the signed-in panel only.
  if (which !== "shell") {
    el("updateBar").classList.add("hidden");
    el("updateDialog").classList.add("hidden");
  }
}

/** What identifies a control across a redraw: its own id, or the attribute that says what it does. */
const FOCUS_ATTRIBUTES = [
  "data-guide-pick",
  "data-guide-retry",
  "data-guide-install",
  "data-guide-continue",
  "data-guide-finish",
  "data-guide-back",
  "data-guide-skip",
  "data-guide-catalog",
  "data-client",
  "data-platform",
  "data-reveal",
  "data-copy-url",
  "data-copy-token",
  "data-copy-part",
] as const;

/** A selector that finds the same control again after its markup was replaced, or null when there is none to find. */
function focusSelector(element: Element | null): string | null {
  if (element === null) return null;
  if (element.id !== "") return `#${CSS.escape(element.id)}`;
  for (const name of FOCUS_ATTRIBUTES) {
    const value = element.getAttribute(name);
    if (value !== null) return `[${name}="${CSS.escape(value)}"]`;
  }
  return null;
}

/**
 * Draws the first-run guide.
 *
 * Replacing markup drops focus, so where it goes is decided here: to the step's
 * heading when the step changed, back to the same control after a redraw (the
 * heading when that control is gone or has become disabled), and to the first
 * thing left to do after an install run. Scroll is put back, and a redraw never
 * scrolls to bring focus into view: a poll must not move the page.
 */
export function paintGuide(markup: { readonly tools: string; readonly body: string }, focus: "heading" | "keep" | "next"): void {
  const root = el("guide");
  const body = el("guideBody");
  const inside = root.contains(document.activeElement);
  const before = inside ? focusSelector(document.activeElement) : null;
  const scrolled = window.scrollY;

  el("guideTools").innerHTML = markup.tools;
  body.innerHTML = markup.body;

  const heading = body.querySelector<HTMLElement>("#guide-step-title");
  const usable = (target: HTMLElement | null): target is HTMLElement => target !== null && (target as HTMLButtonElement).disabled !== true;
  if (focus === "heading") {
    window.scrollTo(0, 0);
    heading?.focus();
    return;
  }
  if (focus === "next") {
    const next = body.querySelector<HTMLElement>("[data-guide-retry]") ?? body.querySelector<HTMLElement>("[data-guide-continue]");
    if (usable(next)) next.focus({ preventScroll: true });
  } else if (inside) {
    const same = before === null ? null : root.querySelector<HTMLElement>(before);
    if (usable(same)) same.focus({ preventScroll: true });
    else heading?.focus({ preventScroll: true });
  }
  window.scrollTo(0, scrolled);
}

/** Replaces one element's contents and nothing else, so focus and scroll are untouched. */
export function patchGuide(id: string, markup: string): void {
  const target = document.getElementById(id);
  if (target !== null) target.innerHTML = markup;
}

/** Says something to a screen reader without moving focus. */
export function announce(text: string): void {
  el("guideLive").textContent = text;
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
