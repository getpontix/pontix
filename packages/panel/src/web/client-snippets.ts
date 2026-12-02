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

/** The environment variable the Codex snippet reads the token from. */
export const CODEX_TOKEN_VAR = "PONTIX_TOKEN";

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
    const parsed = new URL(url);
    return parsed.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  } catch {
    return false;
  }
}

export function snippet(client: ClientId, url: string, token: string): readonly Part[] {
  const bearer = `Bearer ${token}`;
  switch (client) {
    case "claude-code":
      return [
        {
          kind: "terminal",
          text: `claude mcp add --transport http pontix ${shellQuote(url)} --header ${shellQuote(`Authorization: ${bearer}`)}`,
        },
      ];
    case "codex":
      // Codex reads the token from the environment, never from the file, so the
      // config can be shared or committed without carrying it.
      return [
        {
          kind: "file",
          path: "~/.codex/config.toml",
          text: `[mcp_servers.pontix]\nurl = ${tomlString(url)}\nbearer_token_env_var = ${tomlString(CODEX_TOKEN_VAR)}`,
        },
        { kind: "terminal", text: `export ${CODEX_TOKEN_VAR}=${shellQuote(token)}` },
      ];
    case "vscode":
      return [
        {
          kind: "file",
          path: ".vscode/mcp.json",
          text: json({ servers: { pontix: { type: "http", url, headers: { Authorization: bearer } } } }),
        },
      ];
    case "cursor":
      return [
        {
          kind: "file",
          path: "~/.cursor/mcp.json",
          text: json({ mcpServers: { pontix: { url, headers: { Authorization: bearer } } } }),
        },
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
                args: ["-y", "mcp-remote", url, ...(needsAllowHttp(url) ? ["--allow-http"] : []), "--header", "Authorization:${PONTIX_AUTH}"],
                env: { PONTIX_AUTH: bearer },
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
