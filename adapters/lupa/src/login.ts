import { createHash } from "node:crypto";
import { PontixError, RateLimiter, type Logger, type LoginIO } from "@pontix/core/adapter";
import { ADAPTER_ID, INSTANCE_FIELD, TOKEN_FIELD } from "./ids.js";
import { createApiClient, isInstanceId, mintInstanceId } from "./session.js";
import { cardCodeFromToken } from "./token.js";

/**
 * Signs in the way the app does, so the owner never has to copy a token.
 *
 * The app sends `{ cardCode, password, isEncrypted: "Y" }` to `logIn`, where
 * `password` is the MD5 of the password as 32 lowercase hex characters. That is
 * a plain hash, not a key hidden in the app, and this does the same. It adds
 * no protection of its own: the hash is what the server takes as the password,
 * so it is as sensitive as the password and is treated the same way.
 *
 * **What happens to the secrets.** The password and its hash live in two local
 * variables of one function. They are never stored, logged, returned or put in
 * an error: every message in this file is built from fixed text. Only the token
 * the server hands back is returned, and the instance id when this login minted it.
 */

/** The MD5 of the password as 32 lowercase hex characters, which is what the app sends. */
export function hashPassword(password: string): string {
  return createHash("md5").update(password, "utf8").digest("hex");
}

/** The body of the `logIn` call. */
export function loginBody(cardCode: string, password: string): { cardCode: string; password: string; isEncrypted: "Y" } {
  return { cardCode, password: hashPassword(password), isEncrypted: "Y" };
}

const LOGIN_PATH = "logIn";
const JSON_UTF8 = "application/json;charset=utf-8";

const TEXT: Record<"en" | "es", Record<"intro" | "id" | "password" | "empty", string>> = {
  en: {
    intro:
      "Sign in to Club Lupa with the same phone number or card number and password as the app. The password is sent to Lupa as an MD5 hash, " +
      "the way the app does, and is never stored: only the token Lupa returns is kept.",
    id: "Club Lupa phone number or card number:",
    password: "Password:",
    empty: "The phone or card number and the password cannot be empty.",
  },
  es: {
    intro:
      "Inicia sesión en Club Lupa con el mismo teléfono o número de tarjeta y la misma contraseña que en la app. La contraseña se envía a Lupa " +
      "como hash MD5, igual que hace la app, y no se guarda: solo se conserva el token que devuelve Lupa.",
    id: "Teléfono o número de tarjeta Club Lupa:",
    password: "Contraseña:",
    empty: "El teléfono o número de tarjeta y la contraseña no pueden estar vacíos.",
  },
};

function refused(): PontixError {
  return new PontixError(
    "auth_failed",
    "Club Lupa did not accept that phone or card number and password. Check them, in the same form you use in the app, and try again.",
    { adapterId: ADAPTER_ID },
  );
}

function unexpected(what: string): PontixError {
  return new PontixError("upstream_changed", `Club Lupa's sign-in ${what}`, { adapterId: ADAPTER_ID });
}

const silent = { debug() {}, info() {}, warn() {}, error() {} };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What the sign-in answered with: the token, or the reason it is not one. */
export function tokenFromLogin(body: unknown): string {
  if (!isRecord(body) || typeof body["Statuscode"] !== "number") throw unexpected("answered something that is not its usual envelope");
  const status = body["Statuscode"];
  if (status === 401 || status === 403) throw refused();
  if (status !== 200) throw new PontixError("upstream_unavailable", `Club Lupa's sign-in answered Statuscode ${status}`, { adapterId: ADAPTER_ID, upstreamStatus: status });

  // A 200 whose data carries a non-zero ReturnCode is a refusal too.
  const code = isRecord(body["data"]) ? body["data"]["ReturnCode"] : undefined;
  if (typeof code === "number" && code !== 0) throw refused();

  const token = body["token"];
  if (typeof token !== "string" || token === "") throw unexpected("succeeded but carried no token");
  // A token with no card code in it would break every later call, so it is refused now. That is
  // Lupa's answer changing, not something the person typed, so it is not `invalid_input`.
  try {
    cardCodeFromToken(token);
  } catch {
    throw unexpected("returned a token that is not a usable JWT");
  }
  return token;
}

/**
 * `pontix login lupa`: asks for the user and password, signs in, and returns the
 * token (and the instance id when this login minted one) for the CLI or the panel
 * to store. Nothing else leaves this function.
 */
export async function runLupaLogin(
  io: LoginIO,
  current: Readonly<Record<string, string | undefined>>,
  logger: Logger = silent,
): Promise<Readonly<Record<string, string>>> {
  const t = io.locale.toLowerCase().startsWith("es") ? TEXT.es : TEXT.en;
  io.say(t.intro);

  const cardCode = (await io.ask(t.id)).trim();
  const password = await io.ask(t.password, { secret: true });
  if (cardCode === "" || password === "") throw new PontixError("invalid_input", t.empty, { adapterId: ADAPTER_ID });
  if (io.signal.aborted) throw new PontixError("invalid_input", "Sign-in cancelled", { adapterId: ADAPTER_ID });

  const http = createApiClient(new RateLimiter(60), logger);
  const stored = current[INSTANCE_FIELD];
  let instance = isInstanceId(stored) ? stored : undefined;
  let minted = false;

  const attempt = async (): Promise<unknown> => {
    if (instance === undefined) {
      instance = await mintInstanceId(http);
      minted = true;
    }
    try {
      const response = await http.request(LOGIN_PATH, {
        method: "POST",
        headers: { lbinstanceid: instance, "content-type": JSON_UTF8 },
        body: loginBody(cardCode, password),
        // A sign-in only mints a token, so repeating one after a lost answer is harmless.
        safeToRepeat: true,
        // Ctrl-C during the request cancels it.
        signal: io.signal,
      });
      return await response.json().catch(() => {
        throw unexpected("answered something that is not JSON");
      });
    } catch (error) {
      if (!(error instanceof PontixError)) throw error;
      if (error.upstreamStatus === 417) throw new InstanceUnknown();
      if (error.code === "auth_failed") throw refused();
      // Rewritten without its cause, which can carry the request's own details; the code, the
      // status and the retry hint are kept, so a 429 still says how long to wait.
      throw new PontixError(error.code, error.message, {
        adapterId: ADAPTER_ID,
        ...(error.upstreamStatus === undefined ? {} : { upstreamStatus: error.upstreamStatus }),
        ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
      });
    }
  };

  let answer: unknown;
  try {
    answer = await attempt();
  } catch (error) {
    if (!(error instanceof InstanceUnknown)) throw error;
    // The stored instance is not one the server knows: take a new one, once.
    instance = undefined;
    answer = await attempt().catch((retry: unknown) => {
      throw retry instanceof InstanceUnknown ? unexpected("keeps refusing the instance id it handed out") : retry;
    });
  }

  const token = tokenFromLogin(answer);
  return minted && instance !== undefined ? { [TOKEN_FIELD]: token, [INSTANCE_FIELD]: instance } : { [TOKEN_FIELD]: token };
}

class InstanceUnknown extends Error {}
