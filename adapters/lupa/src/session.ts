import {
  HttpClient,
  PontixError,
  UpstreamChangedError,
  type AdapterContext,
  type AdapterSession,
} from "@pontix/core/adapter";
import { ADAPTER_ID, API_BASE_URL, APP_UUID, INSTANCE_FIELD, TOKEN_FIELD } from "./ids.js";
import { MAX_PDF_BYTES } from "./pdf.js";
import { cardCodeFromToken, cleanToken } from "./token.js";

/**
 * What the API calls an instance: an id the server hands out to a caller that
 * has none, and expects back in `lbinstanceid` on every later call. It is a
 * UUID; anything else is refused rather than sent back to the server.
 */
const INSTANCE_ID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;

/** Any anonymous call mints an instance when none is sent; this one is small and cached by nobody. */
const HANDSHAKE_PATH = "getProvinces";

/** What every tool in this connector is handed. */
export interface LupaSession extends AdapterSession {
  /** The `data` of an anonymous call. */
  data(path: string, query?: Query): Promise<unknown>;
  /** The `data` of a call that carries the owner's token. Refuses, with a way forward, when there is none. */
  authedData(path: string, query?: Query): Promise<unknown>;
  /** A PDF the owner's token fetches, as bytes. Refuses one over the size cap. */
  pdf(path: string, query?: Query): Promise<Buffer>;
  /** The club card code, read from the stored token's `sub` claim. */
  card(): string;
}

type Query = Readonly<Record<string, string | number | undefined>>;

/** The API said the instance id was not one it knows: ask for a new one and send the call again. */
class InstanceRejected extends Error {}

function tokenRejected(): PontixError {
  return new PontixError(
    "auth_required",
    "Club Lupa did not accept the stored token. Sign in again with `pontix login lupa` (or from the control " +
      "panel's Club Lupa card); a running server picks the new token up on its own. As a fallback, capture the " +
      "`token` header from your own Club Lupa app and store it as PONTIX_LUPA_TOKEN.",
    { adapterId: ADAPTER_ID },
  );
}

function tokenMissing(): PontixError {
  return new PontixError(
    "auth_required",
    "This tool reads your own Club Lupa account, and no token is stored. Sign in with `pontix login lupa` " +
      "(or from the control panel's Club Lupa card). As a fallback, capture the `token` header your own app sends " +
      "and store it as PONTIX_LUPA_TOKEN. The products, stores and offers tools need no token.",
    { adapterId: ADAPTER_ID },
  );
}

function tooLarge(): PontixError {
  return new PontixError("upstream_changed", `The ticket PDF is larger than ${MAX_PDF_BYTES} bytes, which is not a ticket`, {
    adapterId: ADAPTER_ID,
  });
}

/** The body, refused as soon as it is over the cap: on the declared size, then chunk by chunk, cancelling the stream. */
async function readCapped(response: Response): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_PDF_BYTES) {
    await response.body?.cancel();
    throw tooLarge();
  }
  if (response.body === null) return Buffer.alloc(0);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_PDF_BYTES) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Every answer is `{ Statuscode, Statustext, data }`, and the status is
 * repeated in it. Returns `data`; anything but 200 becomes the error it means.
 */
export function unwrapEnvelope(body: unknown, authed: boolean): unknown {
  if (!isRecord(body) || typeof body["Statuscode"] !== "number") {
    throw new UpstreamChangedError("Club Lupa answered something that is not its usual { Statuscode, data } envelope", {
      adapterId: ADAPTER_ID,
    });
  }
  const status = body["Statuscode"];
  if (status === 200) return body["data"];
  if (status === 417) throw new InstanceRejected();
  if (authed && (status === 401 || status === 403)) throw tokenRejected();

  const text = typeof body["Statustext"] === "string" ? body["Statustext"] : "no text";
  throw new PontixError("upstream_unavailable", `Club Lupa answered Statuscode ${status} (${text})`, {
    adapterId: ADAPTER_ID,
    upstreamStatus: status,
  });
}

/** Whether a value is an instance id: a UUID, which is all the API ever hands out. */
export function isInstanceId(value: string | undefined): value is string {
  return value !== undefined && INSTANCE_ID.test(value);
}

/**
 * The client every call goes through, the sign-in included.
 *
 * The least the API accepted from a plain client: it refuses a call with no
 * `uuid` (418) and tells a caller with no instance id to take one. The app also
 * sends an `Origin`; the calls work without it, so it is not sent.
 */
export function createApiClient(limiter: AdapterContext["limiter"], logger: AdapterContext["logger"]): HttpClient {
  return new HttpClient({
    baseUrl: API_BASE_URL,
    adapterId: ADAPTER_ID,
    limiter,
    logger,
    defaultHeaders: {
      accept: "application/json",
      uuid: APP_UUID,
      "user-agent": "pontix-lupa (read-only client)",
    },
  });
}

/** Asks for an instance id: any call with none gets one handed back instead of data. */
export async function mintInstanceId(http: HttpClient): Promise<string> {
  const response = await http.request(HANDSHAKE_PATH);
  const body: unknown = await response.json().catch(() => undefined);
  const id = isRecord(body) ? body["lbinstanceid"] : undefined;
  if (typeof id !== "string" || !INSTANCE_ID.test(id)) {
    throw new UpstreamChangedError("Club Lupa did not hand out an instance id to a caller without one", {
      adapterId: ADAPTER_ID,
    });
  }
  return id;
}

export async function createSession(context: AdapterContext): Promise<LupaSession> {
  const http = createApiClient(context.limiter, context.logger);

  // Per session, never module scope: two accounts of this adapter share a process.
  const stored = context.credentials[INSTANCE_FIELD];
  let instance: string | undefined = stored !== undefined && INSTANCE_ID.test(stored) ? stored : undefined;
  let minting: Promise<string> | undefined;

  async function mint(): Promise<string> {
    const id = await mintInstanceId(http);
    // Kept for the next start, so the instance is not a new one every time. A refusal
    // (an environment-set value, no store) is not an error: the id still works for this session.
    try {
      await context.persistCredential(INSTANCE_FIELD, id);
    } catch (error) {
      // Saving is a convenience: the id is kept in memory for this session and the call goes on.
      context.logger.warn("could not save the Club Lupa instance id; keeping it for this session only", {
        adapterId: ADAPTER_ID,
        reason: error instanceof Error ? error.message : "unknown",
      });
    }
    return id;
  }

  async function instanceId(): Promise<string> {
    if (instance !== undefined) return instance;
    // One request however many tools ask at once.
    minting ??= mint()
      .then((id) => {
        instance = id;
        return id;
      })
      .finally(() => {
        minting = undefined;
      });
    return await minting;
  }

  function token(): string {
    const value = context.credentials[TOKEN_FIELD];
    if (value === undefined || value === "") throw tokenMissing();
    return cleanToken(value);
  }

  async function once(path: string, query: Query | undefined, authed: boolean, pdf: boolean): Promise<unknown> {
    // The token first: a call that cannot be made must not mint or save an instance id.
    const tokenValue = authed ? token() : undefined;
    const headers: Record<string, string> = { lbinstanceid: await instanceId() };
    if (tokenValue !== undefined) headers[TOKEN_FIELD] = tokenValue;

    let response: Response;
    try {
      response = await http.request(path, { ...(query === undefined ? {} : { query }), headers });
    } catch (error) {
      if (error instanceof PontixError) {
        if (error.upstreamStatus === 417) throw new InstanceRejected();
        if (authed && error.code === "auth_failed") throw tokenRejected();
      }
      throw error;
    }

    let body: unknown;
    if (pdf) {
      // Counted while it streams, so a body with no (or a false) content-length cannot be buffered whole.
      const bytes = await readCapped(response);
      // A PDF is what starts like one, whatever the content-type says.
      if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") return bytes;
      try {
        body = JSON.parse(bytes.toString("utf8"));
      } catch (cause) {
        throw new UpstreamChangedError(`Club Lupa's answer for ${path} was neither a PDF nor valid JSON`, { adapterId: ADAPTER_ID, cause });
      }
      return unwrapEnvelope(body, authed);
    }

    try {
      body = await response.json();
    } catch (cause) {
      throw new UpstreamChangedError(`Club Lupa's answer for ${path} was not valid JSON`, { adapterId: ADAPTER_ID, cause });
    }
    return unwrapEnvelope(body, authed);
  }

  async function call(path: string, query: Query | undefined, authed: boolean, pdf = false): Promise<unknown> {
    try {
      return await once(path, query, authed, pdf);
    } catch (error) {
      if (!(error instanceof InstanceRejected)) throw error;
      // The instance is not one the server knows (it was forgotten, say): take a new one, once.
      instance = undefined;
      try {
        return await once(path, query, authed, pdf);
      } catch (retryError) {
        if (!(retryError instanceof InstanceRejected)) throw retryError;
        throw new PontixError("upstream_unavailable", "Club Lupa keeps refusing the instance id it handed out", {
          adapterId: ADAPTER_ID,
        });
      }
    }
  }

  return {
    data: (path, query) => call(path, query, false),
    authedData: (path, query) => call(path, query, true),
    async pdf(path, query) {
      const answer = await call(path, query, true, true);
      if (Buffer.isBuffer(answer)) return answer;
      // No PDF: the API answered with a message instead, such as "El ticket no existe".
      const message = isRecord(answer) ? answer["Message"] : undefined;
      if (typeof message === "string" && message.trim() !== "") {
        throw new PontixError("invalid_input", `Club Lupa answered: ${message.trim()}`, { adapterId: ADAPTER_ID });
      }
      throw new UpstreamChangedError(`Club Lupa's answer for ${path} was neither a PDF nor a message`, { adapterId: ADAPTER_ID });
    },
    card: () => cardCodeFromToken(token()),
    async healthcheck(): Promise<void> {
      // Anonymous on purpose: the connector is useful without a token, and a
      // missing one must not keep it from starting.
      await call(HANDSHAKE_PATH, undefined, false);
    },
    async close(): Promise<void> {
      // No persistent connection to release.
    },
  };
}
