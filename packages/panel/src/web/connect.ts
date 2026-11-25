import { answerLogin, cancelLogin, pollLogin, type LoginEvent } from "./api.js";
import { linkParts } from "./format.js";
import type { Strings } from "./i18n.js";

/**
 * The step view of an interactive login, drawn into the connector's row.
 *
 * Everything the connector says is put on the page as text, never as markup,
 * and a link is built from an address that passed `linkParts`. The answers go
 * to the panel and nowhere else: this file never writes one into the page, so
 * a password typed here cannot end up in a transcript on screen.
 */

const POLL_MS = 1000;
/** Failed polls in a row before the page stops believing the panel will answer. */
const MAX_FAILURES = 5;

export interface StepsOptions {
  readonly container: HTMLElement;
  readonly session: string;
  readonly token: string | null;
  readonly t: Strings;
  /** Called once, with the final event, when the login is over. */
  readonly onDone: (ok: boolean, message: string) => void;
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

export function runSteps(options: StepsOptions): void {
  const { container, session, token, t } = options;
  container.classList.remove("hidden");
  container.replaceChildren();
  const transcript = document.createElement("div");
  const controls = document.createElement("div");
  controls.className = "stepbar";
  container.append(transcript, controls);

  let after = 0;
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;

  const cancel = button(t.connectCancel, "quiet narrow", () => {
    cancel.disabled = true;
    void cancelLogin(session, token).then(kick, kick);
  });
  controls.append(cancel);

  const finish = (ok: boolean, message: string): void => {
    if (finished) return;
    finished = true;
    if (timer !== undefined) clearTimeout(timer);
    controls.replaceChildren();
    for (const form of transcript.querySelectorAll<HTMLElement>(".question")) form.classList.add("answered");
    options.onDone(ok, message);
  };

  const answer = (event: { id: string }, value: string | boolean, form: HTMLElement): void => {
    for (const control of form.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")) control.disabled = true;
    void answerLogin(session, event.id, value, token).then(
      () => {
        form.classList.add("answered");
        kick();
      },
      () => kick(),
    );
  };

  const draw = (event: LoginEvent): void => {
    if (event.type === "say") {
      const line = document.createElement("p");
      line.className = "say";
      appendText(line, event.text);
      transcript.append(line);
    } else if (event.type === "qr") {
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
      transcript.append(wrap);
    } else if (event.type === "confirm") {
      const form = document.createElement("div");
      form.className = "question";
      const prompt = document.createElement("p");
      prompt.className = "say";
      appendText(prompt, event.prompt);
      form.append(
        prompt,
        button(t.connectAccept, "primary narrow", () => answer(event, true, form)),
        button(t.connectDecline, "quiet narrow", () => answer(event, false, form)),
      );
      transcript.append(form);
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
      form.addEventListener("submit", (submitted) => {
        submitted.preventDefault();
        answer(event, input.value, form);
      });
      label.append(document.createElement("br"), input);
      form.append(label, send);
      transcript.append(form);
      input.focus();
    }
  };

  const tick = async (): Promise<void> => {
    if (finished) return;
    // The row was redrawn under a running login: nobody can answer it now, so
    // it is ended rather than left holding a connection until it times out.
    if (!container.isConnected) {
      finished = true;
      void cancelLogin(session, token).catch(() => {});
      return;
    }
    try {
      const batch = await pollLogin(session, after);
      failures = 0;
      if (batch === null) {
        finish(false, t.connectLost);
        return;
      }
      for (const event of batch.events) {
        after = Math.max(after, event.seq);
        if (event.type === "done") {
          finish(event.ok, event.message);
          return;
        }
        draw(event);
      }
    } catch {
      failures += 1;
      if (failures >= MAX_FAILURES) {
        finish(false, t.connectLost);
        return;
      }
    }
    timer = setTimeout(() => void tick(), POLL_MS);
  };

  function kick(): void {
    if (finished) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => void tick(), 50);
  }

  void tick();
}
