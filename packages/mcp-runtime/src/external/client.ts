import { PontixError, type PontixErrorCode } from "@pontix/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { McpLaunchError } from "./launch-error.js";
import { ErrorCode, McpError, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

/**
 * Pontix as an MCP client of somebody else's server.
 *
 * This is the one place that speaks to an external server's SDK client, so the
 * rest of the runtime only ever sees `PontixError`. What the upstream sends is
 * not trusted: its error text is cut and scrubbed before it can reach a model
 * or a log, and its tool annotations are passed on exactly as given.
 */

/** Longest upstream message kept in an error, so a chatty server cannot flood the model. */
export const MAX_UPSTREAM_MESSAGE_CHARS = 500;

/** Pages of `tools/list` followed before giving up on a server that never stops paging. */
export const MAX_TOOL_PAGES = 50;

export type UpstreamTool = Tool;
export type UpstreamCallResult = Awaited<ReturnType<Client["callTool"]>>;

export interface UpstreamClientOptions {
  /** The server's id in `panel.json`; it is the error's `adapterId` so logs say which server failed. */
  readonly serverId: string;
  /** Covers the `initialize` handshake and each `tools/list` page. */
  readonly connectTimeoutMs?: number;
  readonly callTimeoutMs?: number;
  /** Secret values to cut out of any upstream text before it is kept. */
  readonly secrets?: readonly string[];
  /** The connection ended without `close()` being called: a dead child or a dropped socket. */
  readonly onClose?: () => void;
  /** A transport-level problem outside any request, for the supervisor to log. */
  readonly onError?: (error: PontixError) => void;
  /**
   * The server stopped accepting the sign-in after the connection was up (a
   * revoked grant). The supervisor makes the server unavailable until the owner
   * signs in again; the call that found out still fails with `auth_failed`.
   */
  readonly onSignInRequired?: () => void;
}

export interface UpstreamInfo {
  readonly name: string;
  readonly version: string;
}

/** Replaces every secret with `[redacted]`, longest first so one that contains another goes whole. */
export function scrubSecrets(text: string, secrets: readonly string[]): string {
  const live = secrets.filter((s) => s.length > 0).sort((a, b) => b.length - a.length);
  if (live.length === 0) return text;
  // One pass over the text: replacing one secret at a time would let a later
  // secret match inside the "[redacted]" marker an earlier one left behind.
  const pattern = new RegExp(live.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
  return text.replace(pattern, "[redacted]");
}

function truncate(text: string): string {
  return text.length > MAX_UPSTREAM_MESSAGE_CHARS ? `${text.slice(0, MAX_UPSTREAM_MESSAGE_CHARS)}...` : text;
}

export class UpstreamClient {
  private readonly client: Client;
  private readonly serverId: string;
  private readonly connectTimeoutMs: number;
  private readonly callTimeoutMs: number;
  private readonly secrets: readonly string[];
  private readonly listeners = new Set<() => void>();
  private closing = false;
  private connected = false;
  /** Set when the server stopped accepting the sign-in: what fails after that fails for that reason. */
  private signInLost: string | undefined;

  constructor(
    private readonly makeTransport: () => Transport,
    private readonly options: UpstreamClientOptions,
  ) {
    this.serverId = options.serverId;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
    this.callTimeoutMs = options.callTimeoutMs ?? 30_000;
    this.secrets = options.secrets ?? [];
    this.client = new Client({ name: "pontix", version: "0.0.0" }, { capabilities: {} });
    this.client.onclose = () => {
      // Our own `close()` also lands here; only an unexpected end is news. So
      // does a failed handshake, which the SDK closes itself before `connect()`
      // throws: a drop means a connection that was up, never one that never was.
      const wasUp = this.connected;
      this.connected = false;
      if (!this.closing && wasUp) options.onClose?.();
    };
    this.client.onerror = (error) => options.onError?.(this.map(error, { mayWrite: false, phase: "connect" }));
  }

  async connect(): Promise<UpstreamInfo> {
    try {
      await this.client.connect(this.makeTransport(), { timeout: this.connectTimeoutMs });
    } catch (error) {
      // A half-open transport (a spawned child, an open socket) must not outlive a
      // failed handshake. The caller already gets the thrown error, so this must
      // not also reach `onClose` as a drop: a supervisor that reconnects on both
      // would reconnect twice. A failed client stays closed; the supervisor
      // makes a new one.
      this.closing = true;
      this.listeners.clear();
      await this.client.close().catch(() => undefined);
      // A launch error is not retried by the supervisor, and must reach it as it is.
      if (error instanceof McpLaunchError) throw error;
      throw this.map(error, { mayWrite: false, phase: "connect" });
    }
    this.connected = true;
    const info = this.client.getServerVersion();
    if (this.client.getServerCapabilities()?.tools?.listChanged === true) {
      this.client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        for (const listener of this.listeners) listener();
      });
    }
    return { name: info?.name ?? this.serverId, version: info?.version ?? "unknown" };
  }

  /** Every tool the upstream offers, following `nextCursor` to the end. Annotations are untouched. */
  async listTools(): Promise<readonly UpstreamTool[]> {
    const tools: UpstreamTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES; page++) {
      let result;
      try {
        result = await this.client.listTools(cursor === undefined ? {} : { cursor }, {
          timeout: this.connectTimeoutMs,
        });
      } catch (error) {
        throw this.map(error, { mayWrite: false, phase: "list" });
      }
      tools.push(...result.tools);
      if (result.nextCursor === undefined || result.nextCursor === "") return tools;
      cursor = result.nextCursor;
    }
    throw new PontixError(
      "upstream_changed",
      `The server kept paging its tool list past ${MAX_TOOL_PAGES} pages.`,
      { adapterId: this.serverId },
    );
  }

  /**
   * Forwards one call. `mayWrite` is the caller's word that the tool is not
   * known to be read-only: such a call that may have reached the upstream is
   * reported as `outcome_unknown`, and is never repeated here.
   */
  async callTool(name: string, args: Record<string, unknown>, { mayWrite }: { mayWrite: boolean }): Promise<UpstreamCallResult> {
    // Refused here, before anything is sent, so a write on a dropped or closed
    // connection is reported as not run rather than as maybe run.
    if (!this.connected || this.closing) {
      throw new PontixError("upstream_unavailable", "Pontix is not connected to the server; nothing was sent.", {
        adapterId: this.serverId,
      });
    }
    let result;
    try {
      result = await this.client.callTool({ name, arguments: args }, undefined, { timeout: this.callTimeoutMs });
    } catch (error) {
      throw this.map(error, { mayWrite, phase: "call" });
    }
    if (result.isError === true) {
      throw new PontixError("upstream_unavailable", this.clean(`The server reported an error: ${textOf(result)}`), {
        adapterId: this.serverId,
      });
    }
    return result;
  }

  /** Runs `listener` when the upstream says its tool list changed. Returns the way to stop. */
  onToolsChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Safe to call twice, and before `connect()`. */
  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.listeners.clear();
    await this.client.close().catch(() => undefined);
  }

  private clean(text: string): string {
    return truncate(scrubSecrets(text, this.secrets));
  }

  private map(error: unknown, { mayWrite, phase }: { mayWrite: boolean; phase: "connect" | "list" | "call" }): PontixError {
    if (error instanceof PontixError) return error;
    const text = error instanceof Error ? error.message : String(error);
    const make = (code: PontixErrorCode, message: string, extra: { upstreamStatus?: number } = {}): PontixError =>
      new PontixError(code, this.clean(message), { adapterId: this.serverId, ...extra });
    if (error instanceof McpLaunchError && error.kind === "sign_in_required") {
      this.signInLost = error.message;
      this.options.onSignInRequired?.();
      return make("auth_failed", error.message);
    }
    // The supervisor closes the connection once the sign-in is lost, which fails
    // whatever was in flight as a closed connection; the cause is the sign-in.
    if (this.signInLost !== undefined && phase !== "connect") return make("auth_failed", this.signInLost);

    if (error instanceof StreamableHTTPError) {
      const status = error.code;
      if (status === 401 || status === 403) return make("auth_failed", `The server refused the credentials (HTTP ${status}).`, { upstreamStatus: status });
      // The SDK does not hand over response headers, so Retry-After is not available here.
      if (status === 429) return make("rate_limited", "The server is rate limiting Pontix (HTTP 429).", { upstreamStatus: 429 });
      // 401, 403 and 429 are refusals before any work. Any other status on a
      // write (a 502 from a gateway, a 504) does not say whether the upstream ran it.
      if (phase === "call" && mayWrite) {
        return make("outcome_unknown", `The server answered HTTP ${status ?? "?"} after the call was sent; it may have been carried out. Check the server before repeating it.`, status === undefined ? {} : { upstreamStatus: status });
      }
      return make("upstream_unavailable", `The server answered HTTP ${status}: ${text}`, status === undefined ? {} : { upstreamStatus: status });
    }
    if (error instanceof McpError) {
      if (error.code === ErrorCode.RequestTimeout) {
        if (phase === "call" && mayWrite) {
          return make("outcome_unknown", `The call timed out after ${this.callTimeoutMs} ms; it may have been carried out. Check the server before repeating it.`);
        }
        return make("upstream_unavailable", `The server did not answer within ${phase === "call" ? this.callTimeoutMs : this.connectTimeoutMs} ms.`);
      }
      if (error.code === ErrorCode.ConnectionClosed) {
        return phase === "call" && mayWrite
          ? make("outcome_unknown", "The connection closed after the call was sent; it may have been carried out. Check the server before repeating it.")
          : make("upstream_unavailable", "The connection to the server closed.");
      }
      if (error.code === ErrorCode.InvalidParams) return make("invalid_input", `The server rejected the arguments: ${text}`);
      if (error.code === ErrorCode.MethodNotFound || error.code === ErrorCode.InvalidRequest || error.code === ErrorCode.ParseError) {
        return make("upstream_changed", `The server does not speak the protocol as expected: ${text}`);
      }
      return make("upstream_unavailable", `The server failed: ${text}`);
    }
    // The SDK validates every reply against the protocol's schemas; a reply that
    // fails is a server that changed, not one that is down.
    if (error instanceof Error && "issues" in error && Array.isArray(error.issues)) {
      return make("upstream_changed", "The server sent a reply that does not match the protocol.");
    }
    // Anything else on a write is a transport failure once the request was
    // handed over. Over HTTP the body may already be upstream when the socket
    // resets, and the transport cannot tell those cases apart; the cautious
    // answer is the one that never invites a blind repeat.
    if (phase === "call" && mayWrite) {
      return make("outcome_unknown", `The call failed while being sent: ${text}. It may have reached the server; check it before repeating the call.`);
    }
    return make("upstream_unavailable", phase === "connect" && !this.connected ? `Could not connect to the server: ${text}` : `The server failed: ${text}`);
  }
}

function textOf(result: UpstreamCallResult): string {
  const content = Array.isArray(result.content) ? result.content : [];
  const parts = content.flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : []));
  return parts.length > 0 ? parts.join("\n") : "(no text)";
}
