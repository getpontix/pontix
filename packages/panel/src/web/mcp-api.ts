import type { McpListAnswer, McpServerView, McpTestAnswer } from "./mcp-types.js";

/**
 * Every request the MCP servers pane makes.
 *
 * Writes are always JSON with the session's token in `x-pontix-token`: the
 * panel refuses a write to this section that is not JSON, even with no front
 * door, so a cross-site form cannot reach it.
 */

export type McpResult<T> =
  | { readonly ok: true; readonly value: T }
  /** `error` is the panel's code, or `network` when no answer came. */
  | { readonly ok: false; readonly status: number; readonly error: string; readonly message: string };

async function call<T>(method: string, path: string, token: string | null, body?: unknown): Promise<McpResult<T>> {
  try {
    const response = await fetch(path, {
      method,
      headers: {
        ...(method === "GET" || method === "DELETE" ? {} : { "content-type": "application/json" }),
        "x-pontix-token": token ?? "",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const parsed = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.ok) return { ok: true, value: parsed as T };
    return {
      ok: false,
      status: response.status,
      error: typeof parsed["error"] === "string" ? parsed["error"] : String(response.status),
      message: typeof parsed["message"] === "string" ? parsed["message"] : "",
    };
  } catch {
    return { ok: false, status: 0, error: "network", message: "" };
  }
}

const member = (id: string) => `/api/mcp-servers/${encodeURIComponent(id)}`;

export interface McpApi {
  list(token: string | null): Promise<McpResult<McpListAnswer>>;
  add(body: Record<string, unknown>, token: string | null): Promise<McpResult<{ server: McpServerView }>>;
  edit(id: string, body: Record<string, unknown>, token: string | null): Promise<McpResult<{ server: McpServerView }>>;
  remove(id: string, token: string | null): Promise<McpResult<{ removed: string }>>;
  enable(id: string, enabled: boolean, token: string | null): Promise<McpResult<{ server: McpServerView }>>;
  startTest(id: string, token: string | null): Promise<McpResult<{ runId: string; state: string }>>;
  testResult(id: string, token: string | null): Promise<McpResult<McpTestAnswer>>;
  saveTools(id: string, body: Record<string, unknown>, token: string | null): Promise<McpResult<{ server: McpServerView }>>;
  /** Asks for the address of the service's sign-in page, for a server that signs in with OAuth. */
  startOAuth(id: string, token: string | null): Promise<McpResult<{ authorizationUrl: string }>>;
}

export const mcpApi: McpApi = {
  list: (token) => call("GET", "/api/mcp-servers", token),
  add: (body, token) => call("POST", "/api/mcp-servers", token, body),
  edit: (id, body, token) => call("PUT", member(id), token, body),
  remove: (id, token) => call("DELETE", member(id), token),
  enable: (id, enabled, token) => call("PUT", `${member(id)}/enabled`, token, { enabled }),
  startTest: (id, token) => call("POST", `${member(id)}/test`, token, {}),
  testResult: (id, token) => call("GET", `${member(id)}/test`, token),
  saveTools: (id, body, token) => call("PUT", `${member(id)}/tools`, token, body),
  startOAuth: (id, token) => call("POST", `${member(id)}/oauth/start`, token, {}),
};
