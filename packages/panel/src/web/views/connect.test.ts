import { describe, expect, it } from "vitest";
import { MASK } from "../client-snippets.js";
import { LOCALES } from "../i18n.js";
import { emptyState, type AppState } from "../state.js";
import { connectView, partToCopy } from "./connect.js";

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
    expect(partToCopy(state(), 0)).toContain(TOKEN);
  });

  it("offers every client and marks the chosen one", () => {
    const html = connectView(state({ client: "cursor" }));
    for (const name of ["Claude Code", "Codex CLI", "VS Code", "Cursor", "Claude Desktop"]) expect(html).toContain(name);
    expect(html).toMatch(/data-client="cursor" aria-selected="true"/);
    expect(html).toContain("~/.cursor/mcp.json");
  });

  it("says why the cloud connectors cannot use it", () => {
    expect(connectView(state())).toContain("cannot reach localhost");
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
