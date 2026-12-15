import type { CredentialAnswer, Door } from "./api.js";
import { esc } from "./format.js";
import type { Strings } from "./i18n.js";

/**
 * The gate: what a signed-out visitor sees, which depends on the server's front
 * door. A passphrase install shows the one box it always did; an account install
 * asks for a username and password; a panel waiting for its owner asks for the
 * setup code from its log and the account to create.
 *
 * The markup is a function of a view, and the flow takes the page through
 * `GateDeps`, so all of it runs in node. The page's own file only wires events.
 */

export type { Door };
export type Field = "code" | "username" | "password" | "repeat";

export interface GateValues {
  readonly code: string;
  readonly username: string;
  readonly password: string;
  readonly repeat: string;
}

export interface GateView {
  /** `unknown` until the server has said: a screen to ask again from, never a guessed form. */
  readonly door: Door | "unknown";
  readonly values: GateValues;
  /** One message per field that is wrong; `password` also carries the account door's generic refusal. */
  readonly errors: Readonly<Partial<Record<Field, string>>>;
  /** A message above the form that is not about a field (an account appeared, the server is unreachable). */
  readonly notice: string | null;
  readonly busy: boolean;
  /** Whether the password boxes show their text. Always starts hidden. */
  readonly revealed: boolean;
}

export const EMPTY_VALUES: GateValues = { code: "", username: "", password: "", repeat: "" };

const FIELD_ORDER: readonly Field[] = ["code", "username", "password", "repeat"];

export function freshView(door: GateView["door"]): GateView {
  return { door, values: EMPTY_VALUES, errors: {}, notice: null, busy: false, revealed: false };
}

/** The id a field's input has in the markup, which is also what focus is moved to. */
export function fieldId(field: Field): string {
  return `gate-${field}`;
}

/** The first field that has an error, in the order they appear on screen. */
export function firstWrong(errors: GateView["errors"]): Field | undefined {
  return FIELD_ORDER.find((field) => errors[field] !== undefined);
}

// -- markup ------------------------------------------------------------------

function describedBy(field: Field, view: GateView, help: boolean): string {
  const ids = [...(help ? [`${fieldId(field)}-help`] : []), ...(view.errors[field] === undefined ? [] : [`${fieldId(field)}-err`])];
  return ids.length === 0 ? "" : ` aria-describedby="${ids.join(" ")}"`;
}

function error(field: Field, view: GateView): string {
  const message = view.errors[field];
  return message === undefined ? "" : `<p class="fielderr" id="${fieldId(field)}-err" role="alert">${esc(message)}</p>`;
}

function invalid(field: Field, view: GateView): string {
  return view.errors[field] === undefined ? "" : ' aria-invalid="true"';
}

function textField(field: Field, label: string, view: GateView, extra: string, help = ""): string {
  const id = fieldId(field);
  return (
    `<label for="${id}">${esc(label)}</label>` +
    `<input id="${id}" name="${field}" type="text" value="${esc(view.values[field])}"${extra}${invalid(field, view)}${describedBy(field, view, help !== "")}>` +
    help +
    error(field, view)
  );
}

function passwordField(field: "password" | "repeat", label: string, autocomplete: string, view: GateView, t: Strings, help = "", toggle = false, controls = fieldId("password")): string {
  const id = fieldId(field);
  const shown = view.revealed;
  const button = toggle
    ? `<button type="button" id="gate-reveal" class="quiet reveal" data-gate-reveal aria-controls="${controls}" aria-pressed="${shown}" ` +
      `aria-label="${esc(shown ? t.gateHideLabel : t.gateShowLabel)}">${esc(shown ? t.gateHide : t.gateShow)}</button>`
    : "";
  return (
    `<label for="${id}">${esc(label)}</label>` +
    help +
    `<div class="pwrow"><input id="${id}" name="${field}" type="${shown ? "text" : "password"}" autocomplete="${autocomplete}" value="${esc(view.values[field])}"` +
    `${invalid(field, view)}${describedBy(field, view, help !== "")}>${button}</div>` +
    error(field, view)
  );
}

function submit(label: string, view: GateView): string {
  return `<button class="primary" type="submit" id="enter"${view.busy ? " disabled" : ""}>${esc(label)}</button>`;
}

/** The notice, when there is one: a status, not an alert, because nothing the person typed is wrong. */
function notice(view: GateView): string {
  return view.notice === null ? "" : `<p class="gatenote" role="status">${esc(view.notice)}</p>`;
}

/**
 * The gate's contents for a view, with every dynamic part escaped. The command
 * to read the log is not translated: it is what gets typed.
 */
export function gateMarkup(view: GateView, t: Strings): string {
  const open = (title: string, why: string): string =>
    `<form id="gateForm" novalidate data-door="${view.door}" aria-busy="${view.busy}">` +
    `<h1 id="signInTitle">${esc(title)}</h1><p id="signInWhy">${esc(why)}</p>${notice(view)}`;

  if (view.door === "unknown") {
    return open(t.gateUnreachable, t.gateErrNetwork) + submit(view.busy ? t.gateRetrying : t.gateRetry, view) + "</form>";
  }
  if (view.door === "setup") {
    const help =
      `<p class="hint field" id="${fieldId("code")}-help">${esc(t.gateCodeWhat)}<br>` +
      `${esc(t.gateCodeDocker)} <code>${esc(t.gateCodeCommand)}</code><br>${esc(t.gateCodeTerminal)}</p>`;
    return (
      open(t.gateSetupTitle, t.gateSetupWhy) +
      textField("code", t.gateCodeLabel, view, ' autocomplete="off" autocapitalize="characters" spellcheck="false"', help) +
      textField("username", t.gateUsernameLabel, view, ' autocomplete="username" autocapitalize="none" spellcheck="false"') +
      passwordField("password", t.gatePasswordLabel, "new-password", view, t, `<p class="hint field" id="${fieldId("password")}-help">${esc(t.gatePasswordRule)}</p>`, true, `${fieldId("password")} ${fieldId("repeat")}`) +
      passwordField("repeat", t.gateRepeatLabel, "new-password", view, t) +
      submit(view.busy ? t.gateCreating : t.gateCreate, view) +
      "</form>"
    );
  }
  if (view.door === "account") {
    return (
      open(t.signIn, t.signInWhy) +
      textField("username", t.gateUsernameLabel, view, ' autocomplete="username" autocapitalize="none" spellcheck="false"') +
      passwordField("password", t.gatePasswordLabel, "current-password", view, t, "", true) +
      submit(view.busy ? t.gateSigningIn : t.unlock, view) +
      `<p class="hint" id="gateNote">${esc(t.gateAccountHint)}</p></form>`
    );
  }
  // Exactly the form this panel has always had.
  return (
    open(t.signIn, t.signInWhy) +
    `<label for="pass" id="passLabel">${esc(t.passphrase)}</label>` +
    `<input id="pass" name="passphrase" type="password" autocomplete="current-password" value="${esc(view.values.password)}"${view.errors.password === undefined ? "" : ' aria-invalid="true" aria-describedby="pass-err"'}>` +
    (view.errors.password === undefined ? "" : `<p class="fielderr" id="pass-err" role="alert">${esc(view.errors.password)}</p>`) +
    submit(view.busy ? t.gateSigningIn : t.unlock, view) +
    `<p class="hint" id="gateNote">${esc(t.passphraseHint)}</p></form>`
  );
}

/** The input that gets the focus when a screen is shown: the first one on it. */
export function firstField(door: GateView["door"]): string {
  return door === "unknown" ? "enter" : door === "setup" ? fieldId("code") : door === "account" ? fieldId("username") : "pass";
}

// -- what the server's answer means -----------------------------------------

type Mapped =
  | { readonly kind: "field"; readonly field: Field; readonly message: string }
  /** The panel is not waiting for an owner any more: ask it what it is now. */
  | { readonly kind: "ask"; readonly notice: string | null }
  | { readonly kind: "general"; readonly message: string };

/** A refusal to the setup call, in words for the person who typed. */
export function mapSetupRefusal(code: string, t: Strings): Mapped {
  switch (code) {
    case "wrong_setup_code":
      return { kind: "field", field: "code", message: t.gateErrWrongCode };
    case "username_empty":
      return { kind: "field", field: "username", message: t.gateErrUsernameEmpty };
    case "username_too_long":
      return { kind: "field", field: "username", message: t.gateErrUsernameLong };
    case "username_invalid_characters":
      return { kind: "field", field: "username", message: t.gateErrUsernameChars };
    case "password_too_short":
      return { kind: "field", field: "password", message: t.gateErrPasswordShort };
    case "password_too_long":
      return { kind: "field", field: "password", message: t.gateErrPasswordLong };
    case "already_set_up":
      return { kind: "ask", notice: t.gateAlreadySetUp };
    case "setup_not_available":
      return { kind: "ask", notice: null };
    default:
      return { kind: "general", message: t.gateErrUnknown };
  }
}

// -- the flow ----------------------------------------------------------------

export interface GateDeps {
  t(): Strings;
  /** The panel's own calls; replaced by fakes in tests. */
  api: {
    door(): Promise<Door | null>;
    passphrase(passphrase: string): Promise<string | null>;
    account(username: string, password: string): Promise<CredentialAnswer>;
    setUp(code: string, username: string, password: string): Promise<CredentialAnswer>;
  };
  /** Draws the markup and puts the focus on `focus` (an element id). */
  paint(markup: string, focus: string | null): void;
  /** What the boxes hold right now, or null when the gate is not drawn. */
  read(): GateValues | null;
  /** A session exists: load the panel. Resolves when it has drawn. */
  signedIn(token: string): Promise<void>;
  /** Starts over from the unreachable screen: there may well be a session already. */
  retry(): Promise<void>;
}

export interface Gate {
  /** Re-reads the door from the server and draws the right screen, keeping nothing typed. */
  show(notice?: string | null): Promise<void>;
  /** The server could not be read: says so, with a way to try again. */
  unreachable(): void;
  toggleReveal(): void;
  submit(): Promise<void>;
  /** The current view, for tests and for the page to read the door. */
  view(): GateView;
}

export function createGate(deps: GateDeps): Gate {
  let view: GateView = freshView("unknown");

  function draw(focus: string | null): void {
    deps.paint(gateMarkup(view, deps.t()), focus);
  }

  /** What the person typed is taken into the view first, so a redraw loses none of it. */
  function sync(): void {
    const typed = deps.read();
    if (typed !== null) view = { ...view, values: typed };
  }

  function fail(errors: GateView["errors"], notice: string | null = null): void {
    view = { ...view, busy: false, errors, notice };
    const first = firstWrong(errors);
    // The passphrase screen's one box has its own, older id.
    draw(first === undefined ? null : view.door === "passphrase" ? "pass" : fieldId(first));
  }

  async function show(notice: string | null = null): Promise<void> {
    // Nothing to type into until the server has answered: the form that was
    // there may be the wrong one, and the answer would wipe what was typed.
    deps.paint("", null);
    const door = await deps.api.door();
    // Not the same as an older server: this one could not be asked.
    if (door === null) return unreachable();
    view = { ...freshView(door), notice };
    draw(firstField(view.door));
  }

  function unreachable(): void {
    view = freshView("unknown");
    draw(firstField(view.door));
  }

  return {
    view: () => view,
    show,
    unreachable,

    toggleReveal() {
      sync();
      view = { ...view, revealed: !view.revealed };
      draw(null);
    },

    async submit() {
      if (view.busy) return;
      if (view.door === "unknown") {
        view = { ...view, busy: true };
        draw(null);
        return deps.retry();
      }
      sync();
      const t = deps.t();
      const { code, username, password, repeat } = view.values;

      if (view.door === "setup") {
        // Checked before anything is sent: a typo in the repeat box should not
        // cost a round trip, and above all not a setup attempt.
        if (code.trim() === "") return fail({ code: t.gateErrCodeEmpty });
        if (password !== repeat) return fail({ repeat: t.gateErrMismatch });
      }

      view = { ...view, busy: true, errors: {}, notice: null };
      draw(null);
      try {
        if (view.door === "passphrase") {
          const token = await deps.api.passphrase(password);
          if (token === null) return fail({ password: t.passphraseRejected });
          return await done(token);
        }
        const answer = view.door === "setup" ? await deps.api.setUp(code, username, password) : await deps.api.account(username, password);
        if (answer.ok) return await done(answer.token);
        if (view.door === "account") {
          // One message for a wrong name and a wrong password, as the server says it.
          return fail(answer.status === 401 ? { password: t.gateErrCredentials } : {}, answer.status === 401 ? null : t.gateErrUnknown);
        }
        const mapped = mapSetupRefusal(answer.error, t);
        if (mapped.kind === "field") return fail({ [mapped.field]: mapped.message });
        if (mapped.kind === "ask") return await show(mapped.notice);
        return fail({}, mapped.message);
      } catch {
        return fail({}, t.gateErrNetwork);
      }
    },
  };

  async function done(token: string): Promise<void> {
    // Nothing typed stays in the page once it has been used: not the password,
    // not the code. Drawn empty before the panel loads, and the gate is hidden
    // after, so there is no moment where they are both present.
    view = freshView(view.door === "setup" ? "account" : view.door);
    draw(null);
    await deps.signedIn(token);
  }
}
