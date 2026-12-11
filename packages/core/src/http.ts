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
        // transient failure: `#send` runs `fetch` and nothing else, so the only
        // ones that reach this point were thrown by the `try` above — refused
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

      const init: RequestInit = {
        method: options.method ?? "GET",
        headers,
        signal: controller.signal,
      };
      if (options.body !== undefined) {
        init.body = encoded ? (options.body as string) : JSON.stringify(options.body);
      }
      return await fetch(url, init);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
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
