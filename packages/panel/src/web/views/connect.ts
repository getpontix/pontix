import { CLIENTS, CLIENT_LABELS, MASK, PLACEHOLDER, snippet, type ClientId } from "../client-snippets.js";
import { esc } from "../format.js";
import { format as fmt } from "../i18n.js";
import { stringsFor, type AppState } from "../state.js";

/** The token to put in a snippet: the real one, the mask, or the placeholder when the panel has none. */
export function tokenFor(state: AppState, reveal: boolean): string {
  const answer = state.connect;
  if (answer === null || !answer.available) return PLACEHOLDER;
  return reveal ? answer.token : MASK;
}

/** The address, or null when there is none to show. */
export function urlFor(state: AppState): string | null {
  const answer = state.connect;
  return answer !== null && answer.url !== undefined ? answer.url : null;
}

/**
 * The text a Copy button puts on the clipboard for one part of the current
 * client's snippet. Built from the real token on demand, so the page holds the
 * clear value in no attribute and no text node unless it was revealed.
 */
export function partToCopy(state: AppState, index: number): string | undefined {
  const url = urlFor(state);
  if (url === null) return undefined;
  return snippet(state.client, url, tokenFor(state, true))[index]?.text;
}

/** "Connect a client": the address, the token, and what to paste into each app. */
export function connectView(state: AppState): string {
  const t = stringsFor(state);
  const head = `<div class="bar"><h1>${esc(t.connectTitle)}</h1></div><p class="sub">${esc(t.connectSub)}</p>`;
  const cloud = `<p class="hint">${esc(t.connectCloud)}</p>`;
  const answer = state.connect;

  if (answer === null) return `${head}<p class="empty">${esc(t.connectLoading)}</p>`;

  if (!answer.available && answer.reason === "not_configured") {
    return (
      head +
      `<p class="note">${esc(t.connectStandalone)}</p><p class="hint">${esc(t.connectStandaloneHow)}</p>` +
      cloud
    );
  }

  const url = answer.url as string;
  const hasToken = answer.available;
  const shown = tokenFor(state, state.revealed);

  const endpoint =
    `<div class="kv"><span class="k">${esc(t.connectEndpoint)}</span><code>${esc(url)}</code>` +
    `<button class="quiet narrow" data-copy-url>${esc(t.connectCopy)}</button></div>`;

  const token = hasToken
    ? `<div class="kv"><span class="k">${esc(t.connectToken)}</span><code class="secret">${esc(shown)}</code>` +
      `<button class="quiet narrow" data-reveal aria-pressed="${state.revealed}">${esc(state.revealed ? t.connectHide : t.connectShow)}</button>` +
      `<button class="quiet narrow" data-copy-token>${esc(t.connectCopy)}</button></div>` +
      (state.revealed ? "" : `<p class="hint">${esc(t.connectMasked)}</p>`)
    : `<p class="note">${esc(t.connectNoToken)}</p>`;

  const tabs =
    `<div class="caption">${esc(t.connectClients)}</div><div class="tabs" role="tablist">` +
    CLIENTS.map(
      (id: ClientId) =>
        `<button class="tab" role="tab" data-client="${id}" aria-selected="${state.client === id}">${esc(CLIENT_LABELS[id])}</button>`,
    ).join("") +
    `</div>`;

  const parts = snippet(state.client, url, shown)
    .map((part, index) => {
      const label =
        part.kind === "terminal" ? t.connectTerminal : fmt(t.connectFile, { a: part.path ?? "" });
      // Codex's second part is the one that sets the variable the first reads.
      const why = state.client === "codex" && part.kind === "terminal" ? `<p class="hint">${esc(t.connectCodexEnv)}</p>` : "";
      return (
        `<div class="snip"><div class="snip-bar"><span class="k">${esc(label)}</span>` +
        `<button class="quiet narrow" data-copy-part="${index}">${esc(t.connectCopy)}</button></div>` +
        `<pre>${esc(part.text)}</pre>${why}</div>`
      );
    })
    .join("");

  const desktop = state.client === "claude-desktop" ? `<p class="hint">${esc(t.connectDesktopNode)}</p>` : "";
  return head + `<div class="connect">${endpoint}${token}</div>` + tabs + parts + desktop + cloud;
}
