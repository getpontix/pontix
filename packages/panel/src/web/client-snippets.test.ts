import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { ADDRESS_PLACEHOLDER, CLIENTS, MASK, PLACEHOLDER, PLATFORMS, TOKEN_VAR, copyText, detectPlatform, isLoopbackUrl, snippet } from "./client-snippets.js";

const URL_ = "http://localhost:7800/mcp";
const PROD = "https://pontix-mcp.ravenlab.dev/mcp";
const TOKEN = "t0ken-abcdef0123456789";

const ESCAPE = `sed 's/[\\\\"]/\\\\&/g'`;
const MAC_HELPER = `printf '{"Authorization":"Bearer %s"}' "$(security find-generic-password -s pontix -a mcp -w | ${ESCAPE})"`;
const LINUX_HELPER = `printf '{"Authorization":"Bearer %s"}' "$(secret-tool lookup service pontix account mcp | ${ESCAPE})"`;

/** Single-quotes for a POSIX shell, written out independently of the implementation. */
function quoted(value: string): string {
  return `'${value.split("'").join("'\\''")}'`;
}

/** Undoes the single quoting `shellQuote` applies, the way a POSIX shell does. */
function unquote(arg: string): string {
  return arg.replace(/^'/, "").replace(/'$/, "").replace(/'\\''/g, "'");
}

describe("client snippets", () => {
  it("has a snippet carrying the address for every client and platform", () => {
    for (const client of CLIENTS) {
      for (const platform of PLATFORMS) {
        expect(copyText(snippet(client, URL_, TOKEN, platform)), `${client} ${platform}`).toContain(URL_);
      }
    }
  });

  it("never carries the token when given the mask", () => {
    for (const client of CLIENTS) {
      for (const platform of PLATFORMS) {
        expect(copyText(snippet(client, URL_, MASK, platform)), `${client} ${platform}`).not.toContain(TOKEN);
      }
    }
  });

  it("pins the Claude Code command on macOS, with no token in it", () => {
    const parts = snippet("claude-code", PROD, TOKEN, "macos");
    expect(parts).toHaveLength(1);
    const json = JSON.stringify({ type: "http", url: PROD, headersHelper: MAC_HELPER });
    expect(parts[0]?.text).toBe(
      `security add-generic-password -U -s pontix -a mcp -w && { claude mcp remove -s local pontix >/dev/null 2>&1; claude mcp remove -s user pontix >/dev/null 2>&1; claude mcp add-json -s user pontix ${quoted(json)}; }`,
    );
    expect(parts[0]?.text).not.toContain(TOKEN);
  });

  it("hands Claude Code back the exact JSON after the shell's unquoting", () => {
    const text = snippet("claude-code", PROD, TOKEN, "macos")[0]?.text ?? "";
    const arg = text.slice(text.indexOf("add-json -s user pontix ") + "add-json -s user pontix ".length, -"; }".length);
    expect(JSON.parse(unquote(arg))).toEqual({ type: "http", url: PROD, headersHelper: MAC_HELPER });
  });

  it("pins the Claude Code command on Linux, with no token in it", () => {
    const parts = snippet("claude-code", PROD, TOKEN, "linux");
    const json = JSON.stringify({ type: "http", url: PROD, headersHelper: LINUX_HELPER });
    expect(parts.map((part) => part.text)).toEqual([
      `secret-tool store --label=Pontix service pontix account mcp && { claude mcp remove -s local pontix >/dev/null 2>&1; claude mcp remove -s user pontix >/dev/null 2>&1; claude mcp add-json -s user pontix ${quoted(json)}; }`,
    ]);
    expect(copyText(parts)).not.toContain(TOKEN);
  });

  it("quotes a quote in the address for the shell", () => {
    const text = snippet("claude-code", "http://h/a'b", TOKEN, "macos")[0]?.text ?? "";
    const arg = text.slice(text.indexOf("add-json -s user pontix ") + "add-json -s user pontix ".length, -"; }".length);
    expect(JSON.parse(unquote(arg)).url).toBe("http://h/a'b");
  });

  it("falls back to the variable on Windows for Claude Code", () => {
    expect(snippet("claude-code", PROD, TOKEN, "windows").map((part) => part.text)).toEqual([
      `setx ${TOKEN_VAR} "${TOKEN}"`,
      `claude mcp remove -s local pontix 2>nul & claude mcp remove -s user pontix 2>nul & claude mcp add -s user --transport http pontix "${PROD}" --header "Authorization: Bearer \${${TOKEN_VAR}}"`,
    ]);
  });

  it("keeps the Codex token out of the config file, whatever the system", () => {
    for (const platform of PLATFORMS) {
      const [file, shell] = snippet("codex", URL_, TOKEN, platform);
      expect(file?.text).toBe(`[mcp_servers.pontix]\nurl = "${URL_}"\nbearer_token_env_var = "${TOKEN_VAR}"`);
      expect(file?.text).not.toContain(TOKEN);
      expect(shell?.kind).toBe("terminal");
      expect(shell?.text).toBe(platform === "windows" ? `setx ${TOKEN_VAR} "${TOKEN}"` : `export ${TOKEN_VAR}='${TOKEN}'`);
    }
  });

  it("makes VS Code ask for the token instead of writing it", () => {
    for (const platform of PLATFORMS) {
      const parts = snippet("vscode", URL_, TOKEN, platform);
      expect(parts).toHaveLength(1);
      expect(parts[0]?.path).toBe(".vscode/mcp.json");
      expect(parts[0]?.text).not.toContain(TOKEN);
      expect(JSON.parse(parts[0]?.text ?? "")).toEqual({
        inputs: [{ type: "promptString", id: "pontix-token", description: "Pontix token", password: true }],
        servers: { pontix: { type: "http", url: URL_, headers: { Authorization: "Bearer ${input:pontix-token}" } } },
      });
    }
  });

  it("points Cursor at the environment variable and exports it separately", () => {
    for (const platform of PLATFORMS) {
      const [file, shell] = snippet("cursor", URL_, TOKEN, platform);
      expect(file?.text).not.toContain(TOKEN);
      expect(JSON.parse(file?.text ?? "").mcpServers.pontix).toEqual({
        url: URL_,
        headers: { Authorization: `Bearer \${env:${TOKEN_VAR}}` },
      });
      expect(shell?.text).toBe(platform === "windows" ? `setx ${TOKEN_VAR} "${TOKEN}"` : `export ${TOKEN_VAR}='${TOKEN}'`);
    }
  });

  it("bridges Claude Desktop with mcp-remote and the header in env, on every system", () => {
    for (const platform of PLATFORMS) {
      const config = JSON.parse(copyText(snippet("claude-desktop", URL_, TOKEN, platform)));
      expect(config.mcpServers.pontix).toEqual({
        command: "npx",
        args: ["-y", "mcp-remote", URL_, "--header", "Authorization:${PONTIX_AUTH}"],
        env: { PONTIX_AUTH: `Bearer ${TOKEN}` },
      });
    }
  });

  it("allows plain http for mcp-remote only off localhost", () => {
    const remote = JSON.parse(copyText(snippet("claude-desktop", "http://nas.lan:7800/mcp", TOKEN, "linux")));
    expect(remote.mcpServers.pontix.args).toContain("--allow-http");
    const secure = JSON.parse(copyText(snippet("claude-desktop", "https://pontix.example.com/mcp", TOKEN, "linux")));
    expect(secure.mcpServers.pontix.args).not.toContain("--allow-http");
  });
});

describe.skipIf(process.platform === "win32")("the keychain helper", () => {
  // Run the helper exactly as Claude Code does (`sh -c`), with the keychain
  // replaced by a function, and check it prints JSON carrying the token intact.
  it.each(["0123abcdef", 'with"quote', "back\\slash", 'both\\"mixed'])("prints valid JSON for %j", (token) => {
    const stub = `security() { printf '%s\\n' "$KEYCHAIN_VALUE"; }; `;
    const out = execFileSync("sh", ["-c", stub + MAC_HELPER], {
      encoding: "utf8",
      env: { ...process.env, KEYCHAIN_VALUE: token },
    });
    expect(JSON.parse(out)).toEqual({ Authorization: `Bearer ${token}` });
  });
});

describe("the Windows variable", () => {
  it("passes a token Command Prompt and PowerShell leave alone", () => {
    expect(snippet("codex", PROD, TOKEN, "windows").at(-1)?.text).toBe(`setx ${TOKEN_VAR} "${TOKEN}"`);
  });

  it.each(['a"b', "a%PATH%b", "a^b", "a$b", "a b"])("leaves a placeholder for %j rather than store it wrong", (token) => {
    const text = snippet("codex", PROD, token, "windows").at(-1)?.text ?? "";
    expect(text).toBe(`setx ${TOKEN_VAR} "${PLACEHOLDER}"`);
    expect(text).not.toContain(token);
  });
});

describe("the Windows address", () => {
  it.each(['http://h/a"b', "http://h/a%20b", "http://h/a^b"])("leaves a placeholder for %s", (url) => {
    const text = snippet("claude-code", url, TOKEN, "windows").at(-1)?.text ?? "";
    expect(text).toContain(`"${ADDRESS_PLACEHOLDER}"`);
    expect(text).not.toContain(url);
  });
});

describe("platform detection", () => {
  it.each([
    [{ userAgentData: { platform: "macOS" } }, "macos"],
    [{ userAgentData: { platform: "Windows" } }, "windows"],
    [{ userAgentData: { platform: "Linux" } }, "linux"],
    [{ platform: "MacIntel" }, "macos"],
    [{ platform: "Win32" }, "windows"],
    [{ platform: "Linux x86_64" }, "linux"],
    [{ userAgent: "Mozilla/5.0 (X11; CrOS x86_64)" }, "linux"],
    [{ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" }, "windows"],
    [{}, "linux"],
  ] as const)("reads %j as %s", (nav, expected) => {
    expect(detectPlatform(nav)).toBe(expected);
  });
});

describe("loopback addresses", () => {
  it.each([
    ["http://localhost:7800/mcp", true],
    ["http://127.0.0.1:7800/mcp", true],
    ["http://[::1]:7800/mcp", true],
    ["http://127.0.1.1:7800/mcp", true],
    ["http://0.0.0.0:7800/mcp", true],
    ["http://localhost.:7800/mcp", true],
    ["http://pontix.localhost:7800/mcp", true],
    ["http://127.example.com/mcp", false],
    ["https://pontix-mcp.ravenlab.dev/mcp", false],
    ["http://nas.lan:7800/mcp", false],
    ["not a url", false],
  ])("%s -> %s", (url, expected) => {
    expect(isLoopbackUrl(url)).toBe(expected);
  });
});
