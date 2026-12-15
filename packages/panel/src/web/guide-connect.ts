import { esc } from "./format.js";
import { format as fmt } from "./i18n.js";
import { GUIDE_SUGGESTIONS, type SuggestedId } from "./guide-suggestions.js";
import { guideFrame } from "./guide.js";
import { STRINGS } from "./i18n.js";
import type { AppState } from "./state.js";
import { connectPanel } from "./views/connect.js";

/**
 * Step 2 of the first-run guide: connect your AI.
 *
 * The client choice, the token and the snippets are the Connect view's own
 * (`connectPanel`), not a copy. What is new is the live line above them and the
 * example prompt that appears once a client has connected.
 */

/** Ids of the two parts the poll replaces without redrawing the step. */
export const WAIT_ID = "guide-wait";
export const EXAMPLE_ID = "guide-example";

const stringsFor = (state: Pick<AppState, "locale">) => STRINGS[state.locale];

/** The sentence for what the page believes about the connection. */
export function connectionText(state: AppState): string {
  const t = stringsFor(state).guideConnect;
  const connection = state.guide.connection;
  switch (connection.status) {
    case "connected":
      // The name is the client's own claim, so it is only ever quoted.
      return connection.client === undefined ? t.connected : fmt(t.connectedAs, { a: connection.client });
    case "unsupported":
      return t.unsupported;
    case "unknown":
    case "waiting":
      return t.waiting;
  }
}

/** The live line: a lamp and a sentence. The text is escaped; the name in it is untrusted. */
export function connectionMarkup(state: AppState): string {
  const t = stringsFor(state).guideConnect;
  // Not having read the baseline yet looks exactly like waiting: it is the same sentence.
  const status = state.guide.connection.status === "unknown" ? "waiting" : state.guide.connection.status;
  const lamp = status === "connected" ? "live" : status === "unsupported" ? "dark" : "wait";
  return (
    `<span class="lamp ${lamp}" aria-hidden="true"></span><span class="guide-wait-text" data-guide-conn="${status}">${esc(connectionText(state))}</span>` +
    (status === "waiting" ? `<span class="hint guide-wait-hint">${esc(t.waitingHint)}</span>` : "")
  );
}

/** The connector, among those suggested, that is installed and on, whose example fits best; none gives the general one. */
export function exampleId(state: Pick<AppState, "modules">): SuggestedId | null {
  return GUIDE_SUGGESTIONS.find((id) => state.modules.some((module) => module.id === id && module.enabled)) ?? null;
}

/** One example prompt, shown only once a client has connected. */
export function exampleMarkup(state: AppState): string {
  if (state.guide.connection.status !== "connected") return "";
  const t = stringsFor(state);
  const id = exampleId(state);
  const prompt = id === null ? t.guideConnect.exampleGeneral : t.guide.connectors[id].example;
  return `<p class="guide-try">${esc(t.guideConnect.exampleIntro)}</p><p class="guide-prompt"><q>${esc(prompt)}</q></p>`;
}

export function step2Markup(state: AppState): string {
  const t = stringsFor(state);
  const body =
    `<p class="guide-sub">${esc(t.guideConnect.sub)}</p>` +
    // One status line and one example: the poll replaces these two and nothing else.
    `<div class="guide-wait" id="${WAIT_ID}" data-guide-wait>${connectionMarkup(state)}</div>` +
    `<div class="guide-example" id="${EXAMPLE_ID}">${exampleMarkup(state)}</div>` +
    `<div class="guide-connect">${connectPanel(state)}</div>` +
    // Always available, connected or not.
    `<div class="guide-actions"><button type="button" class="primary guide-go" data-guide-finish>${esc(t.guideConnect.finish)}</button>` +
    `<button type="button" class="quiet guide-go" data-guide-back>${esc(t.guideConnect.back)}</button></div>` +
    `<p class="hint">${esc(t.guideConnect.finishNote)}</p>`;
  return guideFrame(state, 2, t.guideConnect.title, body);
}
