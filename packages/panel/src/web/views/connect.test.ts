import { describe, expect, it } from "vitest";
import { MASK } from "../client-snippets.js";
import { LOCALES } from "../i18n.js";
import { emptyState, type AppState } from "../state.js";
import { apiAccessSection } from "./api-access.js";
import { commandNotes, commandSteps, connectPanel, connectView, hintKeys, partToCopy, showsCloudNote } from "./connect.js";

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
    expect(html).toContain("stays in your system keychain");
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
    // The keychain notes sit beside the command now, so no caveat is left for the bottom.
    ["claude-code", "macos", []],
    ["claude-code", "linux", []],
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

describe("beside the Claude Code command", () => {
  const notes = (over: Partial<AppState>, locale: "en" | "es" = "en"): string =>
    connectView(state({ client: "claude-code", locale, ...over }));

  it("tells a Mac user the prompt wants the token, pasted twice, and that nothing shows", () => {
    const html = notes({ platform: "macos" });
    expect(html).toContain("password data for new item");
    expect(html).toContain("not a password of your own");
    expect(html).toContain("Paste it again");
    expect(html).toContain("Nothing shows while you paste");
  });

  it("says the same in Spanish", () => {
    const html = notes({ platform: "macos" }, "es");
    expect(html).toContain("password data for new item");
    expect(html).toContain("no una contraseña tuya");
    expect(html).toContain("Pégalo otra vez");
    expect(html).toContain("No se ve nada mientras pegas");
  });

  it("says it on Linux too, without the macOS prompt that Linux does not show", () => {
    const html = notes({ platform: "linux" });
    expect(html).toContain("not a password of your own");
    expect(html).not.toContain("password data for new item");
  });

  it("puts the steps above the command, with the token after running it so the clipboard still holds it", () => {
    const html = notes({ platform: "macos" });
    const at = (text: string): number => {
      expect(html).toContain(text);
      return html.indexOf(text);
    };
    expect(at("Copy the command below")).toBeLessThan(at("copy the token above"));
    expect(at("copy the token above")).toBeLessThan(at("type /mcp in Claude Code"));
    expect(at("type /mcp in Claude Code")).toBeLessThan(at("security add-generic-password"));
  });

  it("gives Windows no keychain steps, because its command does not ask for the token", () => {
    expect(commandSteps(state({ client: "claude-code", platform: "windows" }))).toBe("");
  });

  it("shows the address the command points to, near it, so two installs can be told apart", () => {
    const html = commandNotes(state({ client: "claude-code", platform: "macos" }), URL_);
    expect(html).toContain(`<code>${URL_}</code>`);
    expect(notes({ platform: "macos" })).toMatch(/more than one Pontix[^]*<code>http:\/\/localhost:7800\/mcp<\/code>/);
  });

  it("escapes the address it shows", () => {
    const html = notes({ connect: { available: true, url: 'http://x"><img src=1 onerror=alert(1)>/mcp', token: TOKEN } });
    expect(html).not.toContain("<img src=1");
  });

  it("says how to check in Claude Code, on every system", () => {
    for (const platform of ["macos", "linux", "windows"] as const) {
      expect(notes({ platform })).toContain("type /mcp in Claude Code");
      expect(notes({ platform }, "es")).toContain("escribe /mcp en Claude Code");
    }
  });

  it("adds nothing for the other clients", () => {
    expect(notes({ client: "codex" })).not.toContain("type /mcp");
    expect(commandNotes(state({ client: "cursor" }), URL_)).toBe("");
  });

  it("is the same markup the guide uses: the Connect view is its head, the shared panel and then API access", () => {
    const base = state({ platform: "macos" });
    expect(connectView(base).endsWith(connectPanel(base) + apiAccessSection(base))).toBe(true);
    // The guide's step has no API access in it.
    expect(connectPanel(base)).not.toContain("apiAccess");
  });
});
