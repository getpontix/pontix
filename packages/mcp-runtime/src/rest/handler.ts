import type { IncomingMessage, ServerResponse } from "node:http";
import {
  FILE_AREA_PATTERN,
  FILE_REF_PATTERN,
  locateStoredFile,
  scopeAllowsFile,
  sendStoredFile,
  withFirstRequestDeadline,
  type ApiTokenScope,
  type ApiTokenStore,
  type FilesConfig,
  type Logger,
} from "@pontix/core";
import { restrictionFromScope, viewFor, type CatalogueTool, type CallRestriction } from "../engine/index.js";
import { buildOpenApi } from "./openapi.js";
import { errorBody, plainError, statusOf, type ApiErrorBody, type ApiErrorCode } from "./status.js";

/**
 * The REST API on the hub's port: `/api/v1`.
 *
 * Its own module and its own checks, not part of the MCP transports. The SDK's
 * Host check covers only its own routes, and the MCP token is a different
 * credential with a different reach, so nothing here is shared with `/mcp`
 * except the engine behind it.
 *
 * Order of refusal, cheapest and least informative first: the Host (DNS
 * rebinding), an Origin that is not ours (a page in a browser), the token, and
 * only then the route, so a caller without a token cannot tell which routes
 * exist.
 */

export interface RestDeps {
  /** Without one every request is refused as unauthorised: no token exists. */
  readonly tokens: ApiTokenStore | undefined;
  /** The tools served now. Asked on each request, so a change of rules shows at once. */
  readonly catalogue: () => CatalogueTool[];
  /** The `Host` values this server answers to, as the MCP routes read them. */
  readonly allowedHosts: () => readonly string[];
  readonly version: string;
  /**
   * How long from the start of a call its first request may wait for a module's
   * request limit before the call is refused (a deadline, see
   * `withFirstRequestDeadline`).
   */
  readonly maxRateWaitMs?: number;
  /** Where an unexpected failure is recorded. Absent: nowhere. */
  readonly logger?: Logger;
  /** For tests; 1 MiB by default. */
  readonly maxBodyBytes?: number;
  /** Where the stored files are. Absent: there are none to serve. */
  readonly files?: () => FilesConfig | undefined;
}

/** What a route needs to know about the token that asked. */
export interface TokenView {
  readonly id: string;
  readonly restriction: CallRestriction;
  readonly scope: ApiTokenScope;
}

export const API_PREFIX = "/api/v1";
/** The same limit the MCP routes use for a body. */
export const MAX_BODY_BYTES = 1024 * 1024;
/** How long a call's first request may wait for its slot: long enough for a polite wait behind a few calls, short enough for a client that is holding a socket open. */
export const DEFAULT_MAX_RATE_WAIT_MS = 10_000;

const HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const;

export function isApiPath(pathname: string): boolean {
  return pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`);
}

export function createRestHandler(deps: RestDeps): (request: IncomingMessage, response: ServerResponse, url: URL) => Promise<void> {
  const firstRequestWithinMs = deps.maxRateWaitMs ?? DEFAULT_MAX_RATE_WAIT_MS;
  const maxBody = deps.maxBodyBytes ?? MAX_BODY_BYTES;

  const send = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
    response.writeHead(status, { ...HEADERS, "content-type": "application/json; charset=utf-8", ...headers });
    response.end(JSON.stringify(body));
  };
  const fail = (response: ServerResponse, status: number, code: ApiErrorCode, message: string, headers: Record<string, string> = {}): void =>
    send(response, status, plainError(code, message), headers);

  return async (request, response, url) => {
    // Host and Origin first, with nothing said about what is behind them.
    const allowed = deps.allowedHosts();
    if (!allowed.includes(request.headers.host ?? "")) return fail(response, 403, "forbidden", "This Host is not allowed.");
    const origin = request.headers.origin;
    if (origin !== undefined && !originAllowed(origin, allowed)) return fail(response, 403, "forbidden", "Requests from a browser page are not accepted.");

    const secret = bearer(request);
    const found = secret === undefined ? undefined : deps.tokens?.verify(secret);
    if (found === undefined) {
      return fail(response, 401, "unauthorized", "Send an API token as Authorization: Bearer <token>.", {
        "www-authenticate": 'Bearer realm="pontix-api"',
      });
    }
    const token: TokenView = { id: found.id, scope: found.scope, restriction: restrictionFromScope(found.scope) };

    const path = url.pathname;
    const method = request.method ?? "GET";
    const tools = (): CatalogueTool[] => deps.catalogue().flatMap((tool) => viewFor(tool, token.restriction) ?? []);

    if (path === `${API_PREFIX}/tools`) {
      if (method !== "GET") return fail(response, 405, "method_not_allowed", "Use GET.", { allow: "GET" });
      return send(response, 200, { tools: tools().map((tool) => describe(tool, false)) });
    }

    if (path === `${API_PREFIX}/openapi.json`) {
      if (method !== "GET") return fail(response, 405, "method_not_allowed", "Use GET.", { allow: "GET" });
      return send(response, 200, buildOpenApi(tools(), { version: deps.version }));
    }

    const toolName = nameAfter(path, `${API_PREFIX}/tools/`);
    if (toolName !== undefined) {
      if (method !== "GET" && method !== "POST") return fail(response, 405, "method_not_allowed", "Use GET or POST.", { allow: "GET, POST" });
      // The listed tools are the visible ones, so a name outside the scope and a
      // name that does not exist cannot be told apart by anyone holding the token.
      const entry = deps.catalogue().find((candidate) => candidate.name === toolName);
      const view = entry === undefined ? undefined : viewFor(entry, token.restriction);
      if (entry === undefined || view === undefined) return fail(response, 404, "not_found", "There is no such tool.");
      if (method === "GET") return send(response, 200, { tool: describe(view, true) });
      return call(request, response, entry, token);
    }

    const file = /^\/api\/v1\/files\/([^/]+)\/([^/]+)$/.exec(path);
    if (file !== null) {
      if (method !== "GET" && method !== "HEAD") return fail(response, 405, "method_not_allowed", "Use GET.", { allow: "GET, HEAD" });
      return download(request, response, token, decodeSegment(file[1] as string), decodeSegment(file[2] as string));
    }

    return fail(response, 404, "not_found", "There is no such route.");
  };

  /**
   * A file a tool stored, for a token whose scope reaches it. Missing, expired,
   * never existed and out of scope are one answer, so a token learns nothing
   * about files it cannot have. The serving rules are the panel's own.
   */
  function download(request: IncomingMessage, response: ServerResponse, token: TokenView, area: string | undefined, ref: string | undefined): void {
    const config = deps.files?.();
    const found =
      config === undefined || area === undefined || ref === undefined || !FILE_AREA_PATTERN.test(area) || !FILE_REF_PATTERN.test(ref)
        ? undefined
        : locateStoredFile(config, area, ref, Date.now(), "stored");
    if (found === undefined || area === undefined || !scopeAllowsFile(token.scope, area, found.meta.tool)) {
      return fail(response, 404, "not_found", "There is no such file.");
    }
    sendStoredFile(request, response, found, HEADERS);
  }

  async function call(request: IncomingMessage, response: ServerResponse, tool: CatalogueTool, token: TokenView): Promise<void> {
    // A POST with nothing to say (no body, no type) is a call with no arguments;
    // a body must say it is JSON.
    if (!isJson(request.headers["content-type"]) && !(request.headers["content-type"] === undefined && hasNoBody(request))) {
      return fail(response, 415, "unsupported_media_type", "Send the input as application/json.");
    }
    const body = await readJson(request, maxBody);
    if (body.kind === "too_large") {
      // Answered now, and the rest of the body read and thrown away for a while:
      // closing a connection that still has unread data makes the sender see a
      // reset instead of this answer.
      response.once("finish", () => {
        if (!request.complete) setTimeout(() => request.destroy(), DRAIN_GRACE_MS).unref();
      });
      return fail(response, 413, "payload_too_large", `The body is larger than ${maxBody} bytes.`, { connection: "close" });
    }
    if (body.kind === "malformed") return fail(response, 400, "bad_request", "The body is not valid JSON.");

    let result: Awaited<ReturnType<CatalogueTool["invoke"]>>;
    try {
      result = await withFirstRequestDeadline(firstRequestWithinMs, () => tool.invoke(body.value, { via: "rest", tokenId: token.id, restriction: token.restriction }));
    } catch (error) {
      // The engine does not throw; if something did, the operator needs to know
      // which tool and which token, and the client is told nothing more.
      deps.logger?.error("a REST call failed unexpectedly", { tool: tool.name, tokenId: token.id, ...describeFailure(error) });
      return fail(response, 500, "internal_error", "The tool failed unexpectedly. Check the server logs.");
    }

    if (result.ok) {
      return send(response, 200, {
        data: result.data ?? null,
        ...(result.account === undefined ? {} : { account: result.account }),
        cached: result.cached,
        ...(result.files === undefined ? {} : { files: result.files.map((file) => ({ ...file, path: `${API_PREFIX}/files/${file.area}/${file.ref}` })) }),
      });
    }
    const retryAfter = result.error.retryAfterMs;
    send(response, statusOf(result), errorBody(result) satisfies ApiErrorBody, {
      ...(result.error.code === "rate_limited" && retryAfter !== undefined ? { "retry-after": String(Math.max(1, Math.ceil(retryAfter / 1000))) } : {}),
    });
  }
}

function describe(tool: CatalogueTool, withSchema: boolean): Record<string, unknown> {
  return {
    name: tool.name,
    module: tool.moduleId,
    source: tool.source,
    description: tool.description,
    readOnly: tool.readOnly,
    ...(tool.thirdPartyData === undefined ? {} : { thirdPartyData: tool.thirdPartyData }),
    ...(tool.accounts === undefined ? {} : { accounts: tool.accounts }),
    ...(withSchema ? { inputSchema: tool.inputJsonSchema } : {}),
  };
}

/** The token after `Bearer `, or nothing. Never read from the query string: a URL ends up in logs. */
function bearer(request: IncomingMessage): string | undefined {
  const header = request.headers.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return undefined;
  return header.slice("Bearer ".length).trim();
}

/** Whether a page at this origin is one of ours: its host is one this server answers to. */
function originAllowed(origin: string, allowed: readonly string[]): boolean {
  try {
    return allowed.includes(new URL(origin).host);
  } catch {
    // `null`, as a sandboxed page sends, and anything else that is not an origin.
    return false;
  }
}

function isJson(header: string | undefined): boolean {
  return header !== undefined && /^application\/json\s*(;|$)/i.test(header);
}

/**
 * What may be logged of an unexpected failure: its kind and where it came from.
 * Not its message, which can quote the input or a result, and not the
 * stack up to its first frame, where the message is repeated.
 */
function describeFailure(error: unknown): Record<string, string> {
  if (!(error instanceof Error)) return { error: typeof error };
  const code = (error as NodeJS.ErrnoException).code;
  const frame = error.stack?.split("\n").find((line) => line.trimStart().startsWith("at "));
  return { error: error.name, ...(typeof code === "string" ? { code } : {}), ...(frame === undefined ? {} : { at: frame.trim() }) };
}

/** A path segment as the client meant it (`%40` is `@`), or nothing when its escapes are not valid. */
function decodeSegment(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

/** Whether the request carries no body at all: no length, or a length of zero, and no chunked encoding. */
function hasNoBody(request: IncomingMessage): boolean {
  if (request.headers["transfer-encoding"] !== undefined) return false;
  const length = request.headers["content-length"];
  return length === undefined || Number(length) === 0;
}

/** The one path segment after a prefix, decoded, or nothing when there is none or it holds a slash. */
function nameAfter(path: string, prefix: string): string | undefined {
  if (!path.startsWith(prefix)) return undefined;
  const raw = path.slice(prefix.length);
  if (raw === "" || raw.includes("/")) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

type Body = { readonly kind: "ok"; readonly value: unknown } | { readonly kind: "too_large" } | { readonly kind: "malformed" };

/** After a 413, how much of the rest of a body is read and dropped, and for how long, before the connection is cut. */
const DRAIN_MAX_BYTES = 1024 * 1024;
const DRAIN_GRACE_MS = 2_000;

/**
 * Bounded in bytes, as it arrives: the header is a claim, the count is what was
 * sent. An empty body is `{}`.
 *
 * Read with events and not `for await`: leaving that loop early destroys the
 * request, and with it the connection the 413 has to travel on. Past the limit
 * nothing more is kept, only counted, up to `DRAIN_MAX_BYTES`.
 */
function readJson(request: IncomingMessage, limit: number): Promise<Body> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const settle = (body: Body): void => {
      if (settled) return;
      settled = true;
      resolve(body);
    };
    const refuse = (): void => {
      chunks.length = 0;
      settle({ kind: "too_large" });
    };

    const declared = Number(request.headers["content-length"]);
    if (Number.isFinite(declared) && declared > limit) refuse();

    request.on("data", (chunk: Buffer | string) => {
      size += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
      if (settled) {
        // Already refused: only a bounded amount is read and dropped.
        if (size > limit + DRAIN_MAX_BYTES) request.destroy();
        return;
      }
      if (size > limit) return refuse();
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (text.trim() === "") return settle({ kind: "ok", value: {} });
      try {
        settle({ kind: "ok", value: JSON.parse(text) });
      } catch {
        settle({ kind: "malformed" });
      }
    });
    // A connection that broke mid-body has nobody to answer; the handler's
    // answer goes nowhere and the call is not run.
    request.on("error", () => settle({ kind: "malformed" }));
  });
}
