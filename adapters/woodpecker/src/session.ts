import {
  HttpClient,
  PontixError,
  type AdapterContext,
  type AdapterSession,
} from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";
import { splitRepo } from "./repo-name.js";
import { toRepoRef, type RepoRef } from "./shapes.js";

/** Bytes of any answer other than a log that this connector will read: a repository list of a few hundred entries is well under it. */
export const MAX_ANSWER_BYTES = 4 * 1024 * 1024;

/** An answer that is bigger than the limit it was read under. The log tool turns it into a note, every other tool lets it fail. */
export class AnswerTooLarge extends PontixError {
  constructor(what: string, limit: number) {
    super("upstream_unavailable", `The answer to ${what} is larger than the ${limit} bytes this connector reads, so it was not read.`, { adapterId: ADAPTER_ID });
    this.name = "AnswerTooLarge";
  }
}

export interface GetOptions {
  /** What the call is for, in the words of a sentence: "listing the pipelines of acme/api". Goes into error messages. */
  readonly what: string;
  readonly query?: Readonly<Record<string, string | number | undefined>>;
  /** What a 404 means for this call. Woodpecker answers 404 both for a thing that is not there and for one the account may not see. */
  readonly notFound?: string;
  /** What a 403 means for this call, when it is not "the account is refused": a write that needs a permission says which. */
  readonly forbidden?: string;
  readonly maxBytes?: number;
}

/** What a write takes: no query and no body, on purpose, so nothing a caller passes can change what the server does. */
export type PostOptions = Pick<GetOptions, "what" | "notFound" | "forbidden">;

/**
 * What every tool in this connector is handed.
 *
 * Its own module rather than a corner of `index.ts`, because each tool file
 * needs the type and `index.ts` needs the tools — the other way round would be
 * a cycle.
 */
export interface WoodpeckerSession extends AdapterSession {
  /** The server's address as core normalised it: lower case host, trailing slash, sub-path kept. The web UI lives under it. */
  readonly serverUrl: string;
  /** Strings that must never reach a result, whatever a build printed. */
  readonly secrets: readonly string[];
  /** One GET of `/api<path>`, answered as parsed JSON. */
  get(path: string, options: GetOptions): Promise<unknown>;
  /**
   * One POST of `/api<path>` with no query string and no body, answered as parsed JSON. It is never repeated after a failure
   * that could have come after the server acted. Only the restart tool uses it.
   */
  post(path: string, options: PostOptions): Promise<unknown>;
  /** The id and full name of `owner/name`. */
  repo(fullName: string): Promise<RepoRef>;
}

/** The answer's text, read at most `limit` bytes deep. The rest is never downloaded: the stream is cancelled. */
async function readText(response: Response, limit: number, what: string): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel();
    throw new AnswerTooLarge(what, limit);
  }
  if (response.body === null) return "";

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new AnswerTooLarge(what, limit);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Maps the shared client's failures onto what a person can act on. 401 and 403
 * are told apart because only one of them is the saved token's fault.
 */
function explain(error: unknown, options: PostOptions): unknown {
  if (!(error instanceof PontixError)) return error;
  const cause = { adapterId: ADAPTER_ID, cause: error, ...(error.upstreamStatus === undefined ? {} : { upstreamStatus: error.upstreamStatus }) };

  if (error.upstreamStatus === 401) {
    return new PontixError(
      "auth_required",
      `Woodpecker did not accept the saved token while ${options.what}. Sign in again: \`pontix login woodpecker\`, or Connect in the control panel. ` +
        "A token stops working when it is reset in Woodpecker (User settings, CLI and API).",
      cause,
    );
  }
  if (error.upstreamStatus === 403) {
    return new PontixError("auth_failed", options.forbidden ?? `Woodpecker refused this account (HTTP 403) while ${options.what}.`, cause);
  }
  if (error.upstreamStatus === 404) {
    return new PontixError(
      "invalid_input",
      options.notFound ?? `Woodpecker answered 404 while ${options.what}: the thing does not exist, or this account cannot see it (Woodpecker answers 404 to both).`,
      cause,
    );
  }
  if (error.upstreamStatus === 400) {
    return new PontixError("invalid_input", `Woodpecker refused the request as malformed (HTTP 400) while ${options.what}.`, cause);
  }
  return error;
}

export async function createSession(context: AdapterContext): Promise<WoodpeckerSession> {
  const serverUrl = context.credentials["serverUrl"];
  const token = context.credentials["token"];
  if (serverUrl === undefined || token === undefined) {
    // The runtime refuses to build a session without required fields, so this is a guard for a caller that bypassed it.
    throw new PontixError("auth_required", "Woodpecker needs a server address and a token: sign in with `pontix login woodpecker`.", { adapterId: ADAPTER_ID });
  }
  // Core hands the address normalised, with a trailing slash; the API is the `api` folder under it, sub-path included.
  const base = serverUrl.endsWith("/") ? serverUrl : `${serverUrl}/`;

  const http = new HttpClient({
    baseUrl: `${base}api`,
    adapterId: ADAPTER_ID,
    limiter: context.limiter,
    logger: context.logger,
    defaultHeaders: {
      accept: "application/json",
      authorization: `Bearer ${token}`,
      "user-agent": "pontix-woodpecker (+https://pontix.dev)",
    },
  });

  async function send(method: "GET" | "POST", path: string, options: GetOptions): Promise<unknown> {
    let text: string;
    try {
      // A POST is left to the client's default for its method: not repeated, so a 503 that came after the restart cannot become two.
      const response = await http.request(path, { method, ...(options.query === undefined ? {} : { query: options.query }) });
      text = await readText(response, options.maxBytes ?? MAX_ANSWER_BYTES, options.what);
    } catch (error) {
      // A reset or an abort while the body streams is a native error, not a PontixError: the caller still needs a typed one.
      if (!(error instanceof PontixError)) {
        throw new PontixError("upstream_unavailable", `The connection to the server failed while ${options.what}.`, { adapterId: ADAPTER_ID, cause: error });
      }
      throw explain(error, options);
    }
    try {
      return JSON.parse(text) as unknown;
    } catch (cause) {
      // The web UI answers every unknown path under its address with its own HTML page and a 200, so a wrong address or a
      // wrong sub-path looks like this, not like an error status. The body is never quoted: it could be anything.
      throw new PontixError(
        "upstream_changed",
        `The server did not answer JSON while ${options.what}. The address may not be a Woodpecker server, or its sub-path may be wrong: check it in the control panel.`,
        { adapterId: ADAPTER_ID, cause },
      );
    }
  }

  const get = (path: string, options: GetOptions) => send("GET", path, options);
  // No `query` and no `maxBytes` in the type, so a caller cannot add either.
  const post = (path: string, options: PostOptions) => send("POST", path, options);

  return {
    serverUrl: base,
    secrets: [token],
    get,
    post,
    async repo(fullName: string): Promise<RepoRef> {
      const [owner, name] = splitRepo(fullName);
      const payload = await get(`/repos/lookup/${owner}/${name}`, {
        what: `looking up ${fullName}`,
        notFound: `Woodpecker has no repository ${fullName} for this account: the name is wrong, or the repository is not active or not visible to it (Woodpecker answers 404 to both).`,
      });
      return toRepoRef(payload);
    },
    async healthcheck(): Promise<void> {
      // Proves the address is a Woodpecker server and the token is accepted. The answer is the user's own profile, so it is not read.
      await get("/user", { what: "checking the sign-in" });
    },
    async close(): Promise<void> {
      // No persistent connection to release.
    },
  };
}
