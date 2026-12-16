import { CLIENTS, CLIENT_LABELS, MASK, PLACEHOLDER, PLATFORMS, isLoopbackUrl, snippet, type ClientId, type Platform } from "../client-snippets.js";
import { esc } from "../format.js";
import { format as fmt } from "../i18n.js";
import { stringsFor, type AppState } from "../state.js";
import { apiAccessSection } from "./api-access.js";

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
  return snippet(state.client, url, tokenFor(state, true), state.platform)[index]?.text;
}

/** Clients whose snippet differs by system, so the page asks which one. */
export function dependsOnPlatform(client: ClientId): boolean {
  return client === "claude-code" || client === "codex" || client === "cursor";
}

/** The cloud-connector note only makes sense when the address is one only this machine can reach. */
export function showsCloudNote(url: string): boolean {
  return isLoopbackUrl(url);
}

/** The caveats for one client on one system, as dictionary keys chosen here and worded there. */
export function hintKeys(client: ClientId, platform: Platform): readonly (
  | "connectCodexEnv"
  | "connectCursorEnv"
  | "connectDesktopFile"
  | "connectWindowsEnv"
  | "connectWindowsShell"
  | "connectVscodeHint"
  | "connectDesktopNode"
)[] {
  const windows = platform === "windows";
  switch (client) {
    case "claude-code":
      // The keychain notes are not here: they sit beside the command itself (see `commandNotes`).
      return windows ? ["connectWindowsEnv", "connectWindowsShell"] : [];
    case "codex":
      return windows ? ["connectCodexEnv", "connectWindowsEnv"] : ["connectCodexEnv"];
    case "cursor":
      return windows ? ["connectCursorEnv", "connectWindowsEnv"] : ["connectCursorEnv"];
    case "vscode":
      return ["connectVscodeHint"];
    case "claude-desktop":
      return ["connectDesktopFile", "connectDesktopNode"];
  }
}

/**
 * The steps above the Claude Code command on macOS and Linux, in the order they
 * are done. The token comes after the command on purpose: copying the command
 * last would replace the token on the clipboard, and the prompt says "password",
 * so people type one of their own unless told before they get there.
 */
export function commandSteps(state: AppState): string {
  if (state.client !== "claude-code" || state.platform === "windows") return "";
  const t = stringsFor(state);
  const steps = [t.connectStepRun, state.platform === "macos" ? t.connectStepTokenMac : t.connectStepTokenLinux, t.connectCheckClaude];
  return `<ol class="snip-steps">${steps.map((step) => `<li>${esc(step)}</li>`).join("")}</ol>`;
}

/**
 * Under the Claude Code command: where the token is kept and the address this
 * command points to, so someone running two Pontix installs can tell which one
 * it is. Windows has no steps above, so its check (`/mcp`) goes here.
 */
export function commandNotes(state: AppState, url: string): string {
  if (state.client !== "claude-code") return "";
  const t = stringsFor(state);
  const last =
    state.platform === "windows" ? t.connectCheckClaude : state.platform === "macos" ? t.connectKeychainMac : t.connectKeychainLinux;
  return `<p class="hint">${esc(t.connectCommandTarget)} <code>${esc(url)}</code></p><p class="hint">${esc(last)}</p>`;
}

/** "Connect a client": the address, the token, and what to paste into each app. */
export function connectView(state: AppState): string {
  const t = stringsFor(state);
  const head = `<div class="bar"><h1>${esc(t.connectTitle)}</h1></div><p class="sub">${esc(t.connectSub)}</p>`;
  // API access sits only here, not in the first-run guide that reuses `connectPanel`.
  return head + connectPanel(state) + apiAccessSection(state);
}

/**
 * Everything below the title: the address, the token, the client and system
 * choice and the snippets. One function for the Connect view and for step 2 of
 * the first-run guide, so the two cannot drift apart.
 */
export function connectPanel(state: AppState): string {
  const t = stringsFor(state);
  const answer = state.connect;
  const cloudFor = (address: string | undefined): string =>
    address !== undefined && showsCloudNote(address) ? `<p class="hint">${esc(t.connectCloud)}</p>` : "";

  if (answer === null) return `<p class="empty">${esc(t.connectLoading)}</p>`;

  if (!answer.available && answer.reason === "not_configured") {
    return (
      `<p class="note">${esc(t.connectStandalone)}</p><p class="hint">${esc(t.connectStandaloneHow)}</p>` +
      `<p class="hint">${esc(t.connectCloud)}</p>`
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

  const platforms = dependsOnPlatform(state.client)
    ? `<div class="caption">${esc(t.connectPlatform)}</div><div class="tabs" role="tablist">` +
      PLATFORMS.map(
        (id: Platform) =>
          `<button class="tab" role="tab" data-platform="${id}" aria-selected="${state.platform === id}">${esc(t.connectPlatformNames[id])}</button>`,
      ).join("") +
      `</div>`
    : "";

  const parts = snippet(state.client, url, shown, state.platform)
    .map((part, index) => {
      const label =
        part.kind === "terminal" ? t.connectTerminal : fmt(t.connectFile, { a: part.path ?? "" });
      // Codex's second part is the one that sets the variable the first reads.
      const why =
        state.client === "codex" && part.kind === "terminal"
          ? `<p class="hint">${esc(t.connectCodexEnv)}</p>`
          : state.client === "claude-code" && part.kind === "terminal"
            ? commandNotes(state, url)
            : "";
      const steps = part.kind === "terminal" ? commandSteps(state) : "";
      return (
        `<div class="snip">${steps}<div class="snip-bar"><span class="k">${esc(label)}</span>` +
        `<button class="quiet narrow" data-copy-part="${index}">${esc(t.connectCopy)}</button></div>` +
        `<pre>${esc(part.text)}</pre>${why}</div>`
      );
    })
    .join("");

  const hints = hintKeys(state.client, state.platform)
    .map((key) => `<p class="hint">${esc(t[key])}</p>`)
    .join("");
  return `<div class="connect">${endpoint}${token}</div>` + tabs + platforms + parts + hints + cloudFor(url);
}
