import { describe, expect, it } from "vitest";
import { CLIENTS, CODEX_TOKEN_VAR, MASK, copyText, snippet } from "./client-snippets.js";

const URL_ = "http://localhost:7800/mcp";
const TOKEN = "t0ken-abcdef0123456789";

describe("client snippets", () => {
  it("has a snippet carrying the address and the token for every client", () => {
    for (const client of CLIENTS) {
      const text = copyText(snippet(client, URL_, TOKEN));
      expect(text, client).toContain(URL_);
      expect(text, client).toContain(TOKEN);
    }
  });

  it("never carries the token when given the mask", () => {
    for (const client of CLIENTS) {
      const text = copyText(snippet(client, URL_, MASK));
      expect(text, client).toContain(MASK);
      expect(text, client).not.toContain(TOKEN);
    }
  });

  it("writes the Claude Code command", () => {
    expect(copyText(snippet("claude-code", URL_, TOKEN))).toBe(
      `claude mcp add --transport http pontix 'http://localhost:7800/mcp' --header 'Authorization: Bearer ${TOKEN}'`,
    );
  });

  it("quotes a value with a single quote for the shell", () => {
    expect(copyText(snippet("claude-code", URL_, "a'b"))).toContain(`'Authorization: Bearer a'\\''b'`);
  });

  it("keeps the Codex token out of the config file", () => {
    const [file, shell] = snippet("codex", URL_, TOKEN);
    expect(file?.text).toContain("[mcp_servers.pontix]");
    expect(file?.text).toContain(`url = "${URL_}"`);
    expect(file?.text).toContain(`bearer_token_env_var = "${CODEX_TOKEN_VAR}"`);
    expect(file?.text).not.toContain(TOKEN);
    expect(shell?.kind).toBe("terminal");
    expect(shell?.text).toBe(`export ${CODEX_TOKEN_VAR}='${TOKEN}'`);
  });

  it("writes valid JSON for the JSON clients", () => {
    const vscode = JSON.parse(copyText(snippet("vscode", URL_, TOKEN)));
    expect(vscode.servers.pontix).toEqual({ type: "http", url: URL_, headers: { Authorization: `Bearer ${TOKEN}` } });
    const cursor = JSON.parse(copyText(snippet("cursor", URL_, TOKEN)));
    expect(cursor.mcpServers.pontix).toEqual({ url: URL_, headers: { Authorization: `Bearer ${TOKEN}` } });
  });

  it("bridges Claude Desktop with mcp-remote and the header in env", () => {
    const config = JSON.parse(copyText(snippet("claude-desktop", URL_, TOKEN)));
    expect(config.mcpServers.pontix).toEqual({
      command: "npx",
      args: ["-y", "mcp-remote", URL_, "--header", "Authorization:${PONTIX_AUTH}"],
      env: { PONTIX_AUTH: `Bearer ${TOKEN}` },
    });
  });

  it("allows plain http for mcp-remote only off localhost", () => {
    const remote = JSON.parse(copyText(snippet("claude-desktop", "http://nas.lan:7800/mcp", TOKEN)));
    expect(remote.mcpServers.pontix.args).toContain("--allow-http");
    const secure = JSON.parse(copyText(snippet("claude-desktop", "https://pontix.example.com/mcp", TOKEN)));
    expect(secure.mcpServers.pontix.args).not.toContain("--allow-http");
  });
});
