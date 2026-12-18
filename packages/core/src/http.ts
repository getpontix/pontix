import { PontixError } from "./errors.js";
import type { AuthSession } from "./auth.js";
import type { Logger } from "./logger.js";
import type { RateLimiter } from "./rate-limit.js";

export interface HttpClientOptions {
  readonly baseUrl: string;
  readonly adapterId: string;
  readonly limiter: RateLimiter;
  readonly logger: Logger;
  readonly defaultHeaders?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  /**
   * Attach one and every request carries fresh auth headers, and a rejected
   * token is recovered once before the failure reaches the adapter. Omit it
   * for endpoints that need no credentials at all.
   */
  readonly auth?: AuthSession<unknown>;
}

type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

export interface RequestOptions {
  readonly method?: HttpMethod;
  readonly query?: Readonly<Record<string, string | number | boolean | undefined>>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  /**
   * The question to answer: if we cannot tell whether the first send arrived,
   * is sending it again harmless? It is not the RFC's "idempotent", which asks
   * whether the effect is the same, and an effect can be the same while the
   * repeat still costs something, such as a second notification.
   *
   * Left unset, the method decides. Declare `true` only for a request whose
   * repetition creates or changes nothing in the operator's account, such as a
   * sign-in that mints a token; a call that creates a resource must leave it
   * `false`, so a 503 returned after the upstream acted cannot become two.
   */
  readonly safeToRepeat?: boolean;
  /**
   * Aborts the request, and every repeat of it, when it fires: for a sign-in the
   * person can cancel with Ctrl-C. An aborted request is `upstream_unavailable`
   * and is never retried.
   */
  readonly signal?: AbortSignal;
}

/**
 * Keyed by method, as a `Record`, so that adding `PUT` or `PATCH` to
 * `HttpMethod` fails to compile until someone decides what repeating one means.
 * A fallback value would answer for it silently, and a wrong `true` duplicates
 * a write.
 *
 * `PUT` is `false` too: whether a repeat is harmless depends on the endpoint, so a
 * caller that knows its PUT sets a state and nothing else says so with `safeToRepeat`.
 *
 * `DELETE` is `false`, and not because a second delete would destroy anything
 * more: it cannot. The harm is to the report. If the first send landed and its
 * answer was lost, the repeat meets an upstream that says the thing is already
 * gone (Google answers `410 Gone`), and a delete that worked would be handed
 * back as `upstream_unavailable`. `outcome_unknown` is the honest answer to an
 * ambiguous delete, and where the upstream keeps a tombstone it is cheap to
 * settle: read the one resource and see.
 */
const SAFE_TO_REPEAT_BY_METHOD: Record<HttpMethod, boolean> = {
  GET: true,
  POST: false,
  PUT: false,
  DELETE: false,
};

/**
 * The sentence an `outcome_unknown` carries, written once.
 *
 * It is raised from two places — a retryable status we refused to repeat, and a
 * thrown error that stopped on the first attempt — and this text is what a
 * model reads, because the runtime hands it `[code] message`. Two hand-written
 * copies would drift, and the instruction not to resend is the whole point of
 * the code.
 */
function outcomeUnknownMessage(what: string): string {
  return (
    `${what}. The request was sent once and not sent again, because repeating it was not safe, ` +
    `so whether the upstream acted on it is not known. Check its state rather than resending the request.`
  );
}

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

/** Ceiling on an upstream-supplied wait, so a hostile or buggy value cannot park a tool call for hours. */
const MAX_RETRY_AFTER_MS = 60_000;

/**
 * Reads `Retry-After`, which is either a delay in seconds or an HTTP date.
 *
 * Ignoring it means backing off on our own schedule while the upstream has
 * already said what it wants — the opposite of the politeness this project
 * claims — so the value is parsed, sanity-checked and capped.
 */
function readRetryAfter(response: Response): number | undefined {
  const raw = response.headers.get("retry-after");
  if (raw === null) return undefined;

  const seconds = Number(raw);
  const ms = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(raw) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  return Math.min(ms, MAX_RETRY_AFTER_MS);
}

/** The first characters of an error answer's body, for `PontixError.upstreamBody`; nothing if it cannot be read. */
async function readBodyStart(response: Response): Promise<{ upstreamBody?: string }> {
  try {
    const text = (await response.text()).trim().slice(0, 200);
    return text === "" ? {} : { upstreamBody: text };
  } catch {
    return {};
  }
}

/** Same ceiling as `fetch`, so a connector sees no difference in how long a chain may run. */
const MAX_REDIRECTS = 10;

/** The statuses `fetch` follows on its own; any other 3xx is an answer and is handed back. */
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

/**
 * What may leave the origin a request was meant for. None of these carries a
 * credential, and a server that redirects usually wants them to pick a
 * representation. `content-type` is added by `headersForHop` only while a body
 * still travels with the request.
 */
const CROSS_ORIGIN_HEADERS = new Set(["accept", "accept-language", "user-agent"]);

/**
 * The headers one hop of a redirect chain may carry.
 *
 * `fetch` follows a redirect by itself and, across origins, drops only
 * `Authorization` and `Cookie`. A connector can carry its credential in any
 * header (`x-api-key`, `token`), so the browser's list is not enough: it would
 * hand that key to whatever origin the service redirects to. The rule here is
 * the opposite one: off the original origin, nothing goes except an allowlist
 * of headers that carry no credential.
 */
function headersForHop(
  headers: Readonly<Record<string, string>>,
  sameOrigin: boolean,
  hasBody: boolean,
): { sent: Record<string, string>; stripped: string[] } {
  if (sameOrigin) return { sent: { ...headers }, stripped: [] };

  const sent: Record<string, string> = {};
  const stripped: string[] = [];
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (CROSS_ORIGIN_HEADERS.has(lower) || (lower === "content-type" && hasBody)) sent[name] = value;
    else stripped.push(lower);
  }
  return { sent, stripped };
}

/** Frees the connection of a response nobody will read, such as the 3xx of a hop. */
async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Nothing left to free; the redirect itself is what matters.
  }
}

/**
 * Rate-limited HTTP client with bounded retries.
 *
 * Every adapter goes through this instead of calling fetch directly, so the
 * limiter, timeouts and retry ceiling apply uniformly and a single misbehaving
 * connector cannot hammer an upstream.
 */
export class HttpClient {
  readonly #options: Required<Pick<HttpClientOptions, "timeoutMs" | "maxRetries">> & HttpClientOptions;

  constructor(options: HttpClientOptions) {
    this.#options = { timeoutMs: 15_000, maxRetries: 2, ...options };
  }

  async requestJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const response = await this.request(path, options);
    try {
      return (await response.json()) as T;
    } catch (cause) {
      throw new PontixError("upstream_changed", `Response from ${path} was not valid JSON`, {
        adapterId: this.#options.adapterId,
        cause,
      });
    }
  }

  /**
   * Sends a request, recovering once from a rejected token.
   *
   * The retry ceiling for flaky upstreams and the single re-authentication are
   * deliberately separate budgets: a 503 storm must not consume the one attempt
   * that an expired token is entitled to, and vice versa.
   */
  async request(path: string, options: RequestOptions = {}): Promise<Response> {
    const auth = this.#options.auth;
    if (auth === undefined) return await this.#sendWithRetries(path, options, {});

    try {
      return await this.#sendWithRetries(path, options, await auth.headers());
    } catch (error) {
      if (!(error instanceof PontixError) || error.code !== "auth_failed") throw error;

      this.#options.logger.warn("upstream rejected the token; re-authenticating once", {
        adapterId: this.#options.adapterId,
        path,
      });
      auth.invalidate();

      try {
        return await this.#sendWithRetries(path, options, await auth.headers());
      } catch (retryError) {
        if (!(retryError instanceof PontixError) || retryError.code !== "auth_failed") {
          throw retryError;
        }
        // A freshly minted token was rejected too, so staleness was never the
        // problem. This is the operator's to fix, not something to retry.
        throw new PontixError(
          "auth_required",
          `The service rejected a token issued moments ago for ${path}, so a stale one was never the ` +
            `problem. Correct the credentials in the control panel or the environment file.`,
          { adapterId: this.#options.adapterId, cause: retryError },
        );
      }
    }
  }

  async #sendWithRetries(
    path: string,
    options: RequestOptions,
    authHeaders: Readonly<Record<string, string>>,
  ): Promise<Response> {
    const url = this.#buildUrl(path, options.query);
    const safeToRepeat = options.safeToRepeat ?? SAFE_TO_REPEAT_BY_METHOD[options.method ?? "GET"];
    let lastError: unknown;

    for (let attempt = 0; attempt <= this.#options.maxRetries; attempt += 1) {
      await this.#options.limiter.acquire();
      let hintedDelayMs: number | undefined;

      try {
        const response = await this.#send(url, options, authHeaders);
        if (response.ok) return response;
        hintedDelayMs = readRetryAfter(response);

        if (response.status === 401 || response.status === 403) {
          throw new PontixError("auth_failed", `Upstream rejected the credentials (${response.status})`, {
            adapterId: this.#options.adapterId,
            upstreamStatus: response.status,
          });
        }

        // A 429 is the one status repeated whatever the request: the upstream
        // is saying it did not process it, so a second send duplicates nothing,
        // and the rate limiting this project is built around depends on it.
        // Every other retryable status, like a timeout, can arrive after the
        // upstream already acted.
        const mayRepeat = safeToRepeat || response.status === 429;
        if (!RETRYABLE_STATUS.has(response.status) || !mayRepeat || attempt === this.#options.maxRetries) {
          // Among statuses the upstream actually answered with, a retryable one
          // we refused to repeat is the only case where the request was sent
          // and may have been processed. A non-retryable one is the upstream
          // answering and refusing, so that outcome is known. The catch below
          // raises the same code for a thrown error, which is the other source.
          const outcomeUnknown = RETRYABLE_STATUS.has(response.status) && !mayRepeat;
          const code =
            response.status === 429 ? "rate_limited" : outcomeUnknown ? "outcome_unknown" : "upstream_unavailable";
          const answered = `Upstream responded ${response.status} for ${path}`;
          const message = outcomeUnknown ? outcomeUnknownMessage(answered) : answered;
          throw new PontixError(code, message, {
            adapterId: this.#options.adapterId,
            upstreamStatus: response.status,
            ...(await readBodyStart(response)),
            // Pass the upstream's own instruction on to the caller.
            ...(hintedDelayMs === undefined ? {} : { retryAfterMs: hintedDelayMs }),
          });
        }

        lastError = new Error(`status ${response.status}`);
      } catch (error) {
        // A PontixError here is a decision this loop already made, never a
        // transient failure: `#send` runs `fetch` and the redirect rule, so the
        // only ones that reach this point were thrown by the `try` above — refused
        // credentials, or a status it judged final. Retrying a decision is what
        // sent a GET answered 404 three times, because the catch could not tell
        // it from a dropped connection. The answer to a 404 is the same 404.
        if (error instanceof PontixError) throw error;

        // Cancelled by the caller: nothing was wrong upstream, so no repeat and no backoff.
        if (options.signal?.aborted === true) {
          throw new PontixError("upstream_unavailable", `Request to ${path} was cancelled`, {
            adapterId: this.#options.adapterId,
            cause: error,
          });
        }

        // Past here the failure is a thrown one — a timeout, a refused
        // connection — and `!safeToRepeat` has one job: stop a request whose
        // repeat was never safe.
        if (attempt === this.#options.maxRetries || !safeToRepeat) {
          if (!safeToRepeat) {
            // Stopped before a repeat that was never safe, so the request may
            // have arrived even though nothing answered.
            //
            // Deliberately an over-approximation: a refused connection or a
            // failed DNS lookup provably never left this process, and they
            // arrive here as the same thrown error as a timeout after the
            // upstream read the request. The two mistakes are not symmetric —
            // claiming certainty we do not have costs a duplicate write, and
            // claiming doubt we did not need costs one read.
            throw new PontixError("outcome_unknown", outcomeUnknownMessage(`Request to ${path} failed`), {
              adapterId: this.#options.adapterId,
              cause: error,
            });
          }
          throw new PontixError("upstream_unavailable", `Request to ${path} failed`, {
            adapterId: this.#options.adapterId,
            cause: error,
          });
        }
        lastError = error;
      }

      // The upstream's own instruction beats our exponential guess.
      const backoffMs = hintedDelayMs ?? 500 * 2 ** attempt;
      this.#options.logger.warn("retrying upstream request", {
        adapterId: this.#options.adapterId,
        path,
        attempt: attempt + 1,
        backoffMs,
        honouredRetryAfter: hintedDelayMs !== undefined,
      });
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }

    throw new PontixError("upstream_unavailable", `Request to ${path} exhausted retries`, {
      adapterId: this.#options.adapterId,
      cause: lastError,
    });
  }

  async #send(
    url: string,
    options: RequestOptions,
    authHeaders: Readonly<Record<string, string>>,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#options.timeoutMs);
    const abort = (): void => controller.abort();
    if (options.signal?.aborted === true) abort();
    else options.signal?.addEventListener("abort", abort, { once: true });
    try {
      const headers: Record<string, string> = {
        ...this.#options.defaultHeaders,
        ...authHeaders,
        ...options.headers,
      };
      // A string body is already encoded, and only the caller knows into what:
      // a form login is `a=1&b=2`, and JSON-encoding it would send `"a=1&b=2"`,
      // quotes and all — a body the adapter never wrote. So a string goes out
      // untouched, and its type is the caller's to declare. Nothing is
      // defaulted for one: `application/json` would be a plain lie about a
      // form, and fetch labels a header-less string `text/plain;charset=UTF-8`
      // on its own, so the caller that forgets is answered by a 415 naming
      // text/plain — which points at the missing header, not at a parser.
      const encoded = typeof options.body === "string";
      if (options.body !== undefined && !encoded) {
        headers["content-type"] = options.headers?.["content-type"] ?? "application/json";
      }

      const body =
        options.body === undefined ? undefined : encoded ? (options.body as string) : JSON.stringify(options.body);
      return await this.#follow(url, options.method ?? "GET", headers, body, controller.signal);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
    }
  }

  /**
   * Sends the request and follows its redirects itself, so that the headers of
   * each hop are chosen by that hop's origin and not by `fetch`'s short list.
   *
   * The origin that counts is the one the request was first aimed at: the
   * client's headers are meant for it alone. A hop elsewhere gets the allowlist
   * only, and a later hop back to the original origin gets everything again,
   * since the origin is what is being judged, hop by hop. One signal covers the
   * whole chain, so the timeout and a caller's cancel apply to it as a whole.
   */
  async #follow(
    firstUrl: string,
    firstMethod: string,
    firstHeaders: Readonly<Record<string, string>>,
    firstBody: string | undefined,
    signal: AbortSignal,
  ): Promise<Response> {
    const originalOrigin = new URL(firstUrl).origin;
    let current = new URL(firstUrl);
    let method = firstMethod;
    let headers = firstHeaders;
    let body = firstBody;

    for (let hops = 0; ; hops += 1) {
      const { sent, stripped } = headersForHop(headers, current.origin === originalOrigin, body !== undefined);
      if (stripped.length > 0) {
        this.#options.logger.warn("redirected off the original origin; withheld the client's headers", {
          adapterId: this.#options.adapterId,
          origin: current.origin,
          withheld: stripped,
        });
      }

      const init: RequestInit = { method, headers: sent, signal, redirect: "manual" };
      if (body !== undefined) init.body = body;
      const response = await fetch(current.href, init);

      // With `redirect: "manual"` undici hands back the real 3xx and its
      // `location`, not an opaque filtered response. A 3xx without a
      // `location` is an answer like any other, as it is for `fetch`.
      const location = response.headers.get("location");
      if (!REDIRECT_STATUS.has(response.status) || location === null) return response;

      await discardBody(response);
      if (hops >= MAX_REDIRECTS) {
        throw new PontixError("upstream_unavailable", `Request to ${current.origin} was redirected more than ${MAX_REDIRECTS} times`, {
          adapterId: this.#options.adapterId,
          upstreamStatus: response.status,
        });
      }

      let next: URL;
      try {
        next = new URL(location, current);
      } catch (cause) {
        throw new PontixError("upstream_changed", `${current.origin} redirected to an address that is not a URL`, {
          adapterId: this.#options.adapterId,
          cause,
        });
      }
      if (next.protocol !== "http:" && next.protocol !== "https:") {
        throw new PontixError("upstream_changed", `${current.origin} redirected to a ${next.protocol} address, which is not followed`, {
          adapterId: this.#options.adapterId,
        });
      }

      // The rewrite `fetch` makes: a 303 turns anything but HEAD into a GET,
      // and a POST answered 301 or 302 does too. 307 and 308 keep both method
      // and body. A body that is dropped takes its content-type with it.
      const toGet =
        (response.status === 303 && method !== "GET" && method !== "HEAD") ||
        ((response.status === 301 || response.status === 302) && method === "POST");
      if (toGet) {
        method = "GET";
        body = undefined;
        headers = Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== "content-type"));
      }
      current = next;
    }
  }

  #buildUrl(path: string, query: RequestOptions["query"]): string {
    // `new URL("/a", "https://host/api")` silently drops `/api`, and so does
    // the version without the leading slash — the last base segment is treated
    // as a file. Any base with a path prefix would 404 on every request with
    // no hint as to why, so normalise both sides before resolving.
    const base = this.#options.baseUrl.endsWith("/")
      ? this.#options.baseUrl
      : `${this.#options.baseUrl}/`;
    const url = new URL(path.replace(/^\/+/, ""), base);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    return url.toString();
  }
}
