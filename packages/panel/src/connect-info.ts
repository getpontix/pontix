import { readFileSync } from "node:fs";

/** How an MCP client reaches the server beside the panel. See `PanelOptions.mcp`. */
export interface McpConnection {
  readonly url?: string;
  readonly tokenFile?: string;
}

/** What `GET /api/connect` answers. */
export type ConnectAnswer =
  | { readonly available: true; readonly url: string; readonly token: string }
  | { readonly available: false; readonly reason: "not_configured" | "token_unavailable"; readonly url?: string };

const DEFAULT_MCP_URL = "http://localhost:7800/mcp";

/**
 * Whether there is an MCP server to point a client at, and with what.
 *
 * `not_configured` means neither the address nor a token file was given, so the
 * panel is running outside the image. A token file that is missing or empty
 * (an operator who brought their own token through the environment, for one)
 * is reported as such rather than as an empty token a client would send.
 */
export function readConnect(mcp: McpConnection | undefined): ConnectAnswer {
  if (mcp === undefined || (mcp.url === undefined && mcp.tokenFile === undefined)) {
    return { available: false, reason: "not_configured" };
  }
  const url = mcp.url ?? DEFAULT_MCP_URL;
  let token = "";
  try {
    if (mcp.tokenFile !== undefined) token = readFileSync(mcp.tokenFile, "utf8").trim();
  } catch {
    token = "";
  }
  return token === "" ? { available: false, reason: "token_unavailable", url } : { available: true, url, token };
}
