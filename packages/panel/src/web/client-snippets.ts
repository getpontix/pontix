/**
 * What to paste into each MCP client to reach the HTTP server.
 *
 * Pure functions of (client, address, token) and nothing else, so every snippet
 * can be tested without a DOM. The page renders them with `MASK` in place of the
 * token and swaps the real one in only when the person copies or reveals.
 */

export const CLIENTS = ["claude-code", "codex", "vscode", "cursor", "claude-desktop"] as const;
export type ClientId = (typeof CLIENTS)[number];

/** The names a person knows each client by. Product names, so they are not translated. */
export const CLIENT_LABELS: Readonly<Record<ClientId, string>> = {
  "claude-code": "Claude Code",
  codex: "Codex CLI",
  vscode: "VS Code",
  cursor: "Cursor",
  "claude-desktop": "Claude Desktop",
};

/** Shown instead of the token until it is revealed. */
export const MASK = "••••••••••••••••";

/** Shown when the panel has no token to give (the operator brought their own). */
export const PLACEHOLDER = "<your token>";

/** One thing to do: run a command, or put text in a file. */
export interface Part {
  readonly kind: "terminal" | "file";
  /** Where the file lives, for `file`. A path, not prose. */
  readonly path?: string;
  readonly text: string;
}

/**
 * The environment variable clients read the token from. Not `*_TOKEN`: Cursor
 * mishandles such names, and Claude Code blanks credential-looking names in
 * remote headers.
 */
export const TOKEN_VAR = "PONTIX_AUTH";

export const PLATFORMS = ["macos", "linux", "windows"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** The platform the browser runs on; anything that is not Mac or Windows is treated as Linux. */
export function detectPlatform(nav: {
  readonly userAgentData?: { readonly platform?: string };
  readonly platform?: string;
  readonly userAgent?: string;
}): Platform {
  const hint = `${nav.userAgentData?.platform ?? ""} ${nav.platform ?? ""} ${nav.userAgent ?? ""}`.toLowerCase();
  if (/mac|iphone|ipad/.test(hint)) return "macos";
  if (/win/.test(hint)) return "windows";
  return "linux";
}

/** Whether the address points at this machine, where cloud connectors cannot follow. */
export function isLoopbackUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
  // The whole 127/8 block and `*.localhost` resolve to this machine, and 0.0.0.0
  // is a bind address no cloud can dial.
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    /^127(\.\d{1,3}){3}$/.test(host) ||
    host === "[::1]" ||
    host === "0.0.0.0"
  );
}

/** The hosts mcp-remote itself accepts over plain http without `--allow-http`. */
function mcpRemoteAllowsHttp(url: string): boolean {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Single-quoted for a POSIX shell; the only character that needs care is the quote itself. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** TOML basic string: backslash and quote are the characters that can break out of one. */
function tomlString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/**
 * mcp-remote refuses plain http to anything but localhost unless told it is
 * fine; the flag is added only when the address needs it.
 */
function needsAllowHttp(url: string): boolean {
  try {
    return new URL(url).protocol === "http:" && !mcpRemoteAllowsHttp(url);
  } catch {
    return false;
  }
}

/** Sets the variable for the person, in the way each platform keeps it. */
/**
 * Characters Command Prompt and PowerShell leave alone inside double quotes.
 * Pontix generates hex tokens, but an operator may bring their own; one with
 * `"`, `%`, `^` or `$` would be stored wrong by setx without an error.
 */
const WINDOWS_SAFE_TOKEN = /^[A-Za-z0-9._~+/=-]+$/;

/** Shown instead of an address Command Prompt would cut short or expand. */
export const ADDRESS_PLACEHOLDER = "<MCP address>";

/** A double quote, `%`, `^` or a space would break or expand a double-quoted cmd argument. */
function windowsSafe(value: string, placeholder: string): string {
  return /["%^\s]/.test(value) ? placeholder : value;
}

function exportToken(token: string, platform: Platform): Part {
  if (platform !== "windows") return { kind: "terminal", text: `export ${TOKEN_VAR}=${shellQuote(token)}` };
  const value = WINDOWS_SAFE_TOKEN.test(token) ? token : PLACEHOLDER;
  return { kind: "terminal", text: `setx ${TOKEN_VAR} "${value}"` };
}

/**
 * Claude Code: on macOS and Linux the token goes into the system keychain
 * (the store command prompts for it, so it is in no history, process list or
 * file) and `headersHelper` reads it back on every connection.
 */
function claudeCode(url: string, token: string, platform: Platform): readonly Part[] {
  if (platform === "windows") {
    return [
      exportToken(token, platform),
      // `${PONTIX_AUTH}` stays literal: Claude Code expands it when it connects.
      // Command Prompt syntax (the hint says so): `&` runs the add even when there
      // was nothing to remove. The removes drop older entries: the user one would
      // make the add refuse, and a local one (what the earlier snippet wrote, with
      // the token in it) outranks the user scope.
      {
        kind: "terminal",
        text: `claude mcp remove -s local pontix 2>nul & claude mcp remove -s user pontix 2>nul & claude mcp add -s user --transport http pontix "${windowsSafe(url, ADDRESS_PLACEHOLDER)}" --header "Authorization: Bearer \${${TOKEN_VAR}}"`,
      },
    ];
  }
  const mac = platform === "macos";
  const store = mac
    ? "security add-generic-password -U -s pontix -a mcp -w"
    : "secret-tool store --label=Pontix service pontix account mcp";
  const lookup = mac ? "security find-generic-password -s pontix -a mcp -w" : "secret-tool lookup service pontix account mcp";
  // The helper prints JSON, so a `"` or `\` in a self-supplied token is escaped
  // on the way out; Pontix's own tokens are hex and pass through untouched.
  const helper = `printf '{"Authorization":"Bearer %s"}' "$(${lookup} | sed 's/[\\\\"]/\\\\&/g')"`;
  const config = JSON.stringify({ type: "http", url, headersHelper: helper });
  // add-json refuses a name that exists and keeps the old entry, which may be
  // one with the token written in it: remove first, quietly, then add. The
  // earlier snippet registered at local scope, which outranks user scope, so
  // that entry goes too (for the directory the command runs in).
  return [
    {
      kind: "terminal",
      text: `${store} && { claude mcp remove -s local pontix >/dev/null 2>&1; claude mcp remove -s user pontix >/dev/null 2>&1; claude mcp add-json -s user pontix ${shellQuote(config)}; }`,
    },
  ];
}

export function snippet(client: ClientId, url: string, token: string, platform: Platform): readonly Part[] {
  const bearer = `Bearer ${token}`;
  switch (client) {
    case "claude-code":
      return claudeCode(url, token, platform);
    case "codex":
      // Codex reads the token from the environment, never from the file, so the
      // config can be shared or committed without carrying it.
      return [
        {
          kind: "file",
          path: "~/.codex/config.toml",
          text: `[mcp_servers.pontix]\nurl = ${tomlString(url)}\nbearer_token_env_var = ${tomlString(TOKEN_VAR)}`,
        },
        exportToken(token, platform),
      ];
    case "vscode":
      // VS Code asks once and keeps the answer in its secret storage.
      return [
        {
          kind: "file",
          path: ".vscode/mcp.json",
          text: json({
            inputs: [{ type: "promptString", id: "pontix-token", description: "Pontix token", password: true }],
            servers: { pontix: { type: "http", url, headers: { Authorization: "Bearer ${input:pontix-token}" } } },
          }),
        },
      ];
    case "cursor":
      return [
        {
          kind: "file",
          path: "~/.cursor/mcp.json",
          text: json({ mcpServers: { pontix: { url, headers: { Authorization: `Bearer \${env:${TOKEN_VAR}}` } } } }),
        },
        exportToken(token, platform),
      ];
    case "claude-desktop":
      // Claude Desktop speaks stdio, so `mcp-remote` bridges it to the URL. The
      // header value goes through `env` with no space in the argument: mcp-remote
      // documents that spaces inside `args` are not escaped by some clients.
      return [
        {
          kind: "file",
          path: "claude_desktop_config.json",
          text: json({
            mcpServers: {
              pontix: {
                command: "npx",
                args: ["-y", "mcp-remote", url, ...(needsAllowHttp(url) ? ["--allow-http"] : []), "--header", `Authorization:\${${TOKEN_VAR}}`],
                env: { [TOKEN_VAR]: bearer },
              },
            },
          }),
        },
      ];
  }
}

/** What lands on the clipboard: every part, separated, in the order shown. */
export function copyText(parts: readonly Part[]): string {
  return parts.map((part) => part.text).join("\n\n");
}
