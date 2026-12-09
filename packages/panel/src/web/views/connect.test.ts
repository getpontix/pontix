import { describe, expect, it } from "vitest";
import { MASK } from "../client-snippets.js";
import { LOCALES } from "../i18n.js";
import { emptyState, type AppState } from "../state.js";
import { connectView, hintKeys, partToCopy, showsCloudNote } from "./connect.js";

const TOKEN = "t0ken-abcdef0123456789";
const URL_ = "http://localhost:7800/mcp";

function state(over: Partial<AppState> = {}): AppState {
  return { ...emptyState("en"), section: "connect", connect: { available: true, url: URL_, token: TOKEN }, ...over };
}

describe("the Connect pane", () => {
  it("hides the token until it is revealed", () => {
    const html = connectView(state());
    expect(html).not.toContain(TOKEN);
    expect(html).toContain(MASK);
  });

  it("shows it when revealed", () => {
    expect(connectView(state({ revealed: true }))).toContain(TOKEN);
  });

  it("copies the real token even while it is masked", () => {
    expect(partToCopy(state({ client: "codex" }), 1)).toContain(TOKEN);
  });

  it("offers every client and marks the chosen one", () => {
    const html = connectView(state({ client: "cursor" }));
    for (const name of ["Claude Code", "Codex CLI", "VS Code", "Cursor", "Claude Desktop"]) expect(html).toContain(name);
    expect(html).toMatch(/data-client="cursor" aria-selected="true"/);
    expect(html).toContain("~/.cursor/mcp.json");
  });

  it("says why the cloud connectors cannot use a loopback address", () => {
    expect(connectView(state())).toContain("cannot reach localhost");
  });

  it("leaves the cloud note out when the address is public", () => {
    const html = connectView(state({ connect: { available: true, url: "https://pontix-mcp.ravenlab.dev/mcp", token: TOKEN } }));
    expect(html).not.toContain("cannot reach localhost");
    expect(showsCloudNote("https://pontix-mcp.ravenlab.dev/mcp")).toBe(false);
    expect(showsCloudNote("http://[::1]:7800/mcp")).toBe(true);
  });

  it("offers the system picker only where the snippet depends on it", () => {
    expect(connectView(state({ client: "claude-code", platform: "linux" }))).toMatch(/data-platform="linux" aria-selected="true"/);
    expect(connectView(state({ client: "vscode" }))).not.toContain("data-platform");
    expect(connectView(state({ client: "claude-desktop" }))).not.toContain("data-platform");
  });

  it("writes the keychain command and its hint for Claude Code on macOS, without the token", () => {
    const html = connectView(state({ client: "claude-code", platform: "macos" }));
    expect(html).toContain("security add-generic-password");
    expect(html).toContain("keeps it in your system keychain");
    expect(html).not.toContain(TOKEN);
    // Revealed, the token shows in its own field only, never inside the command.
    const revealed = connectView(state({ client: "claude-code", platform: "macos", revealed: true }));
    expect(revealed.split(TOKEN)).toHaveLength(2);
    expect(partToCopy(state({ client: "claude-code", platform: "macos" }), 0)).not.toContain(TOKEN);
  });

  it("copies the real token for the part that sets the variable on Windows", () => {
    expect(partToCopy(state({ client: "claude-code", platform: "windows" }), 0)).toContain(TOKEN);
    expect(connectView(state({ client: "claude-code", platform: "windows" }))).toContain("setx stores it");
  });

  it("explains how to serve over HTTP, with no token, when there is no server beside the panel", () => {
    const html = connectView(state({ connect: { available: false, reason: "not_configured" } }));
    expect(html).toContain("pontix serve --http");
    expect(html).not.toContain("data-copy-token");
    expect(html).not.toContain("data-copy-part");
  });

  it("shows snippets with a placeholder when the token is not readable", () => {
    const html = connectView(state({ connect: { available: false, reason: "token_unavailable", url: URL_ } }));
    expect(html).toContain("&lt;your token&gt;");
    expect(html).not.toContain("data-reveal");
  });

  it("waits while nothing has loaded", () => {
    expect(connectView(state({ connect: null }))).toContain("Loading");
  });

  it("renders in every language without a leftover placeholder", () => {
    for (const locale of LOCALES) {
      const html = connectView(state({ locale, revealed: true }));
      expect(html, locale).not.toMatch(/\{[a-z]\}/);
    }
  });
});

describe("the caveats under each snippet", () => {
  // Every client on every system, so a caveat dropped by a refactor shows here.
  it.each([
    ["claude-code", "macos", ["connectKeychainHint"]],
    ["claude-code", "linux", ["connectKeychainHint"]],
    ["claude-code", "windows", ["connectWindowsEnv", "connectWindowsShell"]],
    ["codex", "macos", ["connectCodexEnv"]],
    ["codex", "linux", ["connectCodexEnv"]],
    ["codex", "windows", ["connectCodexEnv", "connectWindowsEnv"]],
    ["cursor", "macos", ["connectCursorEnv"]],
    ["cursor", "linux", ["connectCursorEnv"]],
    ["cursor", "windows", ["connectCursorEnv", "connectWindowsEnv"]],
    ["vscode", "macos", ["connectVscodeHint"]],
    ["vscode", "windows", ["connectVscodeHint"]],
    ["claude-desktop", "macos", ["connectDesktopFile", "connectDesktopNode"]],
    ["claude-desktop", "windows", ["connectDesktopFile", "connectDesktopNode"]],
  ] as const)("%s on %s shows %j", (client, platform, expected) => {
    expect(hintKeys(client, platform)).toEqual(expected);
  });
});
