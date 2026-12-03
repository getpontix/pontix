import { answerLogin, cancelLogin, pollLogin } from "./api.js";
import type { LoginEvent } from "./contract.js";
import { linkParts } from "./format.js";
import { connectSelector } from "./selectors.js";
import type { Strings } from "./i18n.js";
import { LoginRun } from "./login-run.js";
import { isLoginView, isLoginViewOpen, routeThroughLoginView } from "./login-view.js";

/**
 * The step view of an interactive login, drawn into the connector's row.
 *
 * Everything the connector says is put on the page as text, never as markup,
 * and a link is built from an address that passed `linkParts`. The answers go
 * to the panel and nowhere else: this file never writes one into the page, so
 * a password typed here cannot end up in a transcript on screen.
 *
 * The state is a `LoginRun`, kept here by module and account and not in the
 * row: the row is redrawn whenever the page reloads, and `reattachRuns` draws
 * the same login into the new one.
 */

interface FormParts {
  readonly element: HTMLElement;
  readonly controls: readonly (HTMLButtonElement | HTMLInputElement)[];
  readonly error: HTMLElement;
}

interface View {
  readonly container: HTMLElement;
  readonly transcript: HTMLElement;
  readonly bar: HTMLElement;
  readonly forms: Map<string, FormParts>;
  /** The one QR on show: a refreshed code replaces it in place. */
  qr: { readonly image: HTMLImageElement; readonly wrap: HTMLElement } | undefined;
  drawn: number;
}

interface Entry {
  readonly id: string;
  readonly account: string;
  readonly run: LoginRun;
  t: Strings;
  view: View | undefined;
}

const entries = new Map<string, Entry>();
const keyOf = (id: string, account: string): string => `${id}@${account}`;

/** Whether this account of this module has a login the page is carrying. */
export function isRunning(id: string, account: string): boolean {
  return entries.has(keyOf(id, account));
}

export interface StartOptions {
  readonly id: string;
  readonly account: string;
  readonly session: string;
  readonly token: string | null;
  readonly t: Strings;
  /**
   * Called once, when the login is over. The row may have been redrawn since.
   * `cancelled` is an end the operator asked for: the step view is already
   * closed by then and there is nothing to report.
   */
  readonly onDone: (ok: boolean, message: string, cancelled: boolean) => void;
}

/** Starts carrying a login, or picks up the one already carried for the same session. */
export function startRun(options: StartOptions): void {
  const key = keyOf(options.id, options.account);
  const existing = entries.get(key);
  if (existing !== undefined && existing.run.session === options.session) {
    reattachRuns(document, options.t);
    return;
  }
  const run = new LoginRun(
    options.session,
    options.token,
    { poll: pollLogin, answer: answerLogin, cancel: cancelLogin },
    options.t.connectLost,
  );
  const entry: Entry = { id: options.id, account: options.account, run, t: options.t, view: undefined };
  entries.set(key, entry);
  run.whenDone((ok, message, cancelled) => {
    entries.delete(key);
    if (cancelled) closeView(entry);
    options.onDone(ok, message, cancelled);
  });
  attach(entry, document);
  run.start();
}

/**
 * Draws every running login into the freshly rendered rows. A login whose row
 * is gone (the module was disabled, the account removed) is ended: nobody can
 * answer it any more.
 */
export function reattachRuns(root: ParentNode, t: Strings): void {
  for (const entry of [...entries.values()]) {
    entry.t = t;
    if (!attach(entry, root)) entry.run.abandon();
  }
}

/** Where a login's step view goes, and the button that started it. */
function slots(root: ParentNode, entry: Entry): { container: HTMLElement | null; button: HTMLButtonElement | null } {
  return {
    container: root.querySelector<HTMLElement>(connectSelector("steps", entry.id, entry.account)),
    button: root.querySelector<HTMLButtonElement>(connectSelector("button", entry.id, entry.account)),
  };
}

function attach(entry: Entry, root: ParentNode): boolean {
  const { container, button } = slots(root, entry);
  if (container === null) return false;
  // The new row's button is a fresh element; it must not offer a second login.
  if (button !== null) button.disabled = true;
  container.classList.remove("hidden");
  container.replaceChildren();
  const transcript = document.createElement("div");
  const bar = document.createElement("div");
  bar.className = "stepbar";
  container.append(transcript, bar);
  entry.view = { container, transcript, bar, forms: new Map(), qr: undefined, drawn: 0 };
  entry.run.onUpdate = () => sync(entry);
  sync(entry);
  return true;
}

/** Empties the step view and hides it: the row is as it was before Connect. */
function closeView(entry: Entry): void {
  const view = entry.view;
  if (view === undefined) return;
  view.container.replaceChildren();
  view.container.classList.add("hidden");
  const note = view.container.ownerDocument.querySelector<HTMLElement>(connectSelector("note", entry.id, entry.account));
  if (note !== null) {
    note.textContent = "";
    note.className = "verdict";
  }
  entry.view = undefined;
}

/** A text node, with http(s) addresses made into links that leave the panel safely. */
export function appendText(into: HTMLElement, text: string): void {
  for (const part of linkParts(text)) {
    if (part.href === undefined) {
      into.append(document.createTextNode(part.text));
      continue;
    }
    const link = document.createElement("a");
    link.href = part.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = part.text;
    // The sign-in browser's address, as the CLI prints it: the panel opens and
    // later closes that tab itself.
    if (isLoginView(part.href)) routeThroughLoginView(link);
    into.append(link);
  }
}

function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = className;
  element.textContent = label;
  element.addEventListener("click", onClick);
  return element;
}

/** Brings the attached view up to what the run holds. Never touches what was typed. */
function sync(entry: Entry): void {
  const view = entry.view;
  if (view === undefined) return;
  const { run, t } = entry;
  for (; view.drawn < run.events.length; view.drawn += 1) draw(entry, view, run.events[view.drawn] as LoginEvent);

  for (const [qid, form] of view.forms) {
    const answered = run.result !== undefined || run.pending !== qid;
    const busy = run.sending === qid;
    form.element.classList.toggle("answered", answered);
    for (const control of form.controls) control.disabled = answered || busy;
    form.error.textContent = run.refused === qid ? t.connectAnswerFailed : "";
  }

  if (run.result !== undefined) {
    // An end that failed on its own keeps what it said, which is useful, and
    // gets a way to put it away. A success is reloaded away; a cancel is closed.
    view.bar.replaceChildren();
    if (!run.result.ok && !run.cancelled) view.bar.append(button(t.connectClose, "quiet narrow", () => closeView(entry)));
  } else if (view.bar.childElementCount === 0) {
    view.bar.append(button(t.connectCancel, "quiet narrow", () => void run.cancel()));
  }
}

function draw(entry: Entry, view: View, event: LoginEvent): void {
  const { run, t } = entry;
  if (event.type === "say") {
    // "Open the sign-in browser at …" while that window is already open in
    // front of the operator is one instruction too many. It is drawn when the
    // window was blocked or closed, since its link is then the way back.
    if (isLoginViewOpen() && linkParts(event.text).some((part) => part.href !== undefined && isLoginView(part.href))) return;
    const line = document.createElement("p");
    line.className = "say";
    appendText(line, event.text);
    view.transcript.append(line);
  } else if (event.type === "qr") {
    // The connector refreshes its code every few seconds, and the old one no
    // longer works: swap the image in place and keep a single hint.
    if (view.qr !== undefined) {
      view.qr.image.src = event.src;
      return;
    }
    const wrap = document.createElement("div");
    wrap.className = "qr";
    const image = document.createElement("img");
    // From this origin, behind the session: the CSP allows nothing else.
    image.src = event.src;
    image.alt = t.connectScan;
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = t.connectScan;
    wrap.append(image, hint);
    view.transcript.append(wrap);
    view.qr = { image, wrap };
  } else if (event.type === "confirm") {
    const form = document.createElement("div");
    form.className = "question";
    const prompt = document.createElement("p");
    prompt.className = "say";
    appendText(prompt, event.prompt);
    const accept = button(t.connectAccept, "primary narrow", () => void run.answer(event.id, true));
    const decline = button(t.connectDecline, "quiet narrow", () => void run.answer(event.id, false));
    const error = document.createElement("p");
    error.className = "verdict bad";
    form.append(prompt, accept, decline, error);
    view.transcript.append(form);
    view.forms.set(event.id, { element: form, controls: [accept, decline], error });
  } else if (event.type === "ask") {
    const form = document.createElement("form");
    form.className = "question";
    const label = document.createElement("label");
    label.className = "say";
    appendText(label, event.prompt);
    const input = document.createElement("input");
    input.className = "newname";
    // A password box for a secret, and never remembered by the browser.
    input.type = event.secret ? "password" : "text";
    input.autocomplete = "off";
    input.setAttribute("aria-label", event.prompt);
    const send = document.createElement("button");
    send.type = "submit";
    send.className = "primary narrow";
    send.textContent = t.connectSend;
    const error = document.createElement("p");
    error.className = "verdict bad";
    form.addEventListener("submit", (submitted) => {
      submitted.preventDefault();
      void run.answer(event.id, input.value);
    });
    label.append(document.createElement("br"), input);
    form.append(label, send, error);
    view.transcript.append(form);
    view.forms.set(event.id, { element: form, controls: [input, send], error });
    input.focus();
  }
}
