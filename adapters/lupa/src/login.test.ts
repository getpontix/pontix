import { afterEach, describe, expect, it, vi } from "vitest";
import type { LoginIO } from "@pontix/core/adapter";
import { CARD, fakeToken } from "./__fixtures__/api.js";
import adapter from "./index.js";
import { APP_UUID } from "./ids.js";
import { hashPassword, loginBody, runLupaLogin, tokenFromLogin } from "./login.js";

/** Everything below is made up: no real card, user, password or token. */
const USER = "123456789";
const PASSWORD = "correct horse battery staple";
const HASH = hashPassword(PASSWORD);
const MINTED = "00000000-0000-4000-8000-0000000000aa";
const STORED = "11111111-2222-4333-8444-555555555555";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

interface Terminal {
  readonly io: LoginIO;
  readonly said: string[];
  readonly asked: { prompt: string; secret: boolean }[];
}

function terminal(answers: string[], locale = "en"): Terminal {
  const said: string[] = [];
  const asked: Terminal["asked"] = [];
  const queue = [...answers];
  const io: LoginIO = {
    say: (text) => said.push(text),
    ask: async (prompt, options) => {
      asked.push({ prompt, secret: options?.secret === true });
      return queue.shift() ?? "";
    },
    confirm: async () => false,
    showQr: () => undefined,
    signal: new AbortController().signal,
    locale,
  };
  return { io, said, asked };
}

interface Call {
  readonly path: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string | undefined;
}

/** The API as observed: a handshake for a caller with no instance, and a `logIn` that answers as the test says. */
function api(answer: (call: Call) => Response, options: { known?: string[] } = {}) {
  const known = new Set(options.known ?? []);
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const call: Call = { path: url.pathname.replace("/egapi/api/Lupa/", ""), method: init?.method ?? "GET", headers, body: init?.body as string | undefined };
    calls.push(call);
    if (headers["uuid"] !== APP_UUID) return new Response("{}", { status: 418 });
    if (headers["lbinstanceid"] === undefined) {
      known.add(MINTED);
      return new Response(JSON.stringify({ Statuscode: 200, Statustext: "Success", lbinstanceid: MINTED }));
    }
    if (!known.has(headers["lbinstanceid"])) return new Response(JSON.stringify({ Statuscode: 417 }), { status: 417 });
    return answer(call);
  });
  return { fetchMock, calls };
}

const success = (token = fakeToken()) =>
  new Response(
    JSON.stringify({
      Statuscode: 200,
      Statustext: "Success",
      token,
      data: { ReturnCode: 0, ReturnMessage: "Autenticazione OK", LoyaltyCard: CARD, body: {} },
    }),
  );

/** What the API answered to an unknown user, observed live: HTTP 403 with this envelope. */
const refusedLogin = () =>
  new Response(
    JSON.stringify({ Statuscode: 403, Statustext: "Invalid login credentials", data: { ReturnCode: 12, ReturnMessage: "El usuario no es correcto. Por favor, revisa los datos introducidos." } }),
    { status: 403 },
  );

describe("the password transform and the request body", () => {
  it("hashes with MD5 as 32 lowercase hex characters (known vector)", () => {
    expect(hashPassword("password")).toBe("5f4dcc3b5aa765d61d8327deb882cf99");
    expect(hashPassword("password")).toMatch(/^[0-9a-f]{32}$/);
    expect(hashPassword("")).toBe("d41d8cd98f00b204e9800998ecf8427e");
    // UTF-8, not Latin-1: the same bytes the app hashes.
    expect(hashPassword("contraseña")).toBe("4c882dcb24bcb1bc225391a602feca7c");
  });

  it("builds the body the app sends, with the hash and never the password", () => {
    expect(loginBody(USER, "password")).toEqual({ cardCode: USER, password: "5f4dcc3b5aa765d61d8327deb882cf99", isEncrypted: "Y" });
    expect(Object.keys(loginBody(USER, "password"))).toEqual(["cardCode", "password", "isEncrypted"]);
  });
});

describe("signing in", () => {
  it("asks for the user and the password (secret), signs in, and returns the token and the instance id it minted", async () => {
    const { fetchMock, calls } = api(() => success());
    vi.stubGlobal("fetch", fetchMock);
    const term = terminal([` ${USER} `, PASSWORD]);

    const stored = await runLupaLogin(term.io, {});

    expect(term.asked).toEqual([
      { prompt: expect.stringContaining("Club Lupa user / card number"), secret: false },
      { prompt: expect.stringContaining("Password"), secret: true },
    ]);
    expect(stored).toEqual({ token: expect.stringMatching(/^[\w-]+\.[\w-]+\.[\w-]+$/), instanceId: MINTED });

    const login = calls.find((call) => call.path === "logIn");
    expect(login?.method).toBe("POST");
    expect(login?.headers).toMatchObject({ "content-type": "application/json;charset=utf-8", uuid: APP_UUID, lbinstanceid: MINTED });
    expect(JSON.parse(login?.body ?? "{}")).toEqual({ cardCode: USER, password: HASH, isEncrypted: "Y" });
    expect(login?.body).not.toContain(PASSWORD);
  });

  it("returns only fields the connector declares, so they are stored through the usual path", async () => {
    const { fetchMock } = api(() => success());
    vi.stubGlobal("fetch", fetchMock);
    const stored = await runLupaLogin(terminal([USER, PASSWORD]).io, {});
    const declared = adapter.credentials.fields.map((field) => field.name);
    for (const name of Object.keys(stored)) expect(declared).toContain(name);
  });

  it("reuses a stored instance id and returns only the token", async () => {
    const { fetchMock, calls } = api(() => success(), { known: [STORED] });
    vi.stubGlobal("fetch", fetchMock);

    const stored = await runLupaLogin(terminal([USER, PASSWORD]).io, { instanceId: STORED });
    expect(Object.keys(stored)).toEqual(["token"]);
    expect(calls.map((call) => call.path)).toEqual(["logIn"]);
    expect(calls[0]?.headers["lbinstanceid"]).toBe(STORED);
  });

  it("takes a new instance, once, when the stored one is unknown to the server", async () => {
    const { fetchMock, calls } = api(() => success());
    vi.stubGlobal("fetch", fetchMock);

    const stored = await runLupaLogin(terminal([USER, PASSWORD]).io, { instanceId: STORED });
    expect(stored["instanceId"]).toBe(MINTED);
    expect(calls.map((call) => call.path)).toEqual(["logIn", "getProvinces", "logIn"]);
  });

  it("prompts in Spanish when the person reads Spanish", async () => {
    const { fetchMock } = api(() => success());
    vi.stubGlobal("fetch", fetchMock);
    const term = terminal([USER, PASSWORD], "es");
    await runLupaLogin(term.io, {});
    expect(term.asked[0]?.prompt).toContain("Usuario / número de tarjeta Club Lupa");
    expect(term.said.join(" ")).toContain("hash MD5");
  });

  it("refuses an empty user or password before any request", async () => {
    const { fetchMock } = api(() => success());
    vi.stubGlobal("fetch", fetchMock);
    await expect(runLupaLogin(terminal(["", PASSWORD]).io, {})).rejects.toMatchObject({ code: "invalid_input" });
    await expect(runLupaLogin(terminal([USER, ""]).io, {})).rejects.toMatchObject({ code: "invalid_input" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a login that fails", () => {
  it("says the card or password is wrong when the API answers 403 (the shape seen live)", async () => {
    const { fetchMock } = api(refusedLogin);
    vi.stubGlobal("fetch", fetchMock);

    await expect(runLupaLogin(terminal([USER, PASSWORD]).io, {})).rejects.toMatchObject({
      code: "auth_failed",
      message: expect.stringMatching(/did not accept that card number or user and password/),
    });
  });

  it("treats a 200 whose ReturnCode is not 0 as a refusal too, and a 401", async () => {
    for (const response of [
      () => new Response(JSON.stringify({ Statuscode: 200, token: fakeToken(), data: { ReturnCode: 13 } })),
      () => new Response(JSON.stringify({ Statuscode: 401 }), { status: 401 }),
      () => new Response(JSON.stringify({ Statuscode: 403 })),
    ]) {
      vi.stubGlobal("fetch", api(response).fetchMock);
      await expect(runLupaLogin(terminal([USER, PASSWORD]).io, {})).rejects.toMatchObject({ code: "auth_failed" });
    }
  });

  it.each([
    ["no token", { Statuscode: 200, data: { ReturnCode: 0 } }, "upstream_changed"],
    ["an empty token", { Statuscode: 200, token: "", data: { ReturnCode: 0 } }, "upstream_changed"],
    ["a token that is not a JWT", { Statuscode: 200, token: "nope", data: { ReturnCode: 0 } }, "invalid_input"],
    ["another status", { Statuscode: 500 }, "upstream_unavailable"],
    ["not an envelope", ["x"], "upstream_changed"],
  ])("reports %s as %s", async (_name, body, code) => {
    vi.stubGlobal("fetch", api(() => new Response(JSON.stringify(body))).fetchMock);
    await expect(runLupaLogin(terminal([USER, PASSWORD]).io, {})).rejects.toMatchObject({ code });
  });

  it("reports an answer that is not JSON as upstream_changed", async () => {
    vi.stubGlobal("fetch", api(() => new Response("<html>")).fetchMock);
    await expect(runLupaLogin(terminal([USER, PASSWORD]).io, {})).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it("reads the token from the top level of the response", () => {
    const token = fakeToken();
    expect(tokenFromLogin({ Statuscode: 200, token, data: { ReturnCode: 0, token: "something else" } })).toBe(token);
  });
});

describe("the password never leaves except as the hash in the request", () => {
  it("is in no log, no error, no prompt, no return value, on success", async () => {
    const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.stubGlobal("fetch", api(() => success()).fetchMock);
    const term = terminal([USER, PASSWORD]);

    const stored = await runLupaLogin(term.io, {});

    const everything = JSON.stringify([stored, term.said, term.asked, out.mock.calls, err.mock.calls, warn.mock.calls, stdout.mock.calls, stderr.mock.calls]);
    for (const secret of [PASSWORD, HASH]) expect(everything).not.toContain(secret);
    // The identifier is the owner's too: it is typed, sent, and nothing more.
    expect(everything).not.toContain(USER);
  });

  it("is in no error when the login fails, however it fails", async () => {
    const out = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const seen: string[] = [];
    const answers = [refusedLogin, () => new Response("<html>"), () => new Response(JSON.stringify({ Statuscode: 500 })), () => new Response(JSON.stringify({ Statuscode: 200 }))];
    for (const answer of answers) {
      vi.stubGlobal("fetch", api(answer).fetchMock);
      try {
        await runLupaLogin(terminal([USER, PASSWORD]).io, {});
      } catch (error) {
        seen.push(JSON.stringify({ message: (error as Error).message, cause: String((error as Error).cause ?? ""), stack: (error as Error).stack?.split("\n")[0] }));
      }
    }
    expect(seen).toHaveLength(answers.length);
    for (const text of [...seen, JSON.stringify(out.mock.calls)]) {
      for (const secret of [PASSWORD, HASH, USER]) expect(text).not.toContain(secret);
    }
  });

  it("is in no error when the network itself fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        if (new URL(input).pathname.endsWith("logIn")) throw new Error(`connect failed for ${String(init?.body)}`);
        return new Response(JSON.stringify({ Statuscode: 200, lbinstanceid: MINTED }));
      }),
    );
    const error = await runLupaLogin(terminal([USER, PASSWORD]).io, {}).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    // The message is fixed text; a cause that holds the request is the runtime's, and is not part of it.
    expect((error as Error).message).not.toContain(HASH);
    expect((error as Error).message).not.toContain(PASSWORD);
    expect((error as Error).cause).toBeUndefined();
  });
});

describe("the connector declares the login", () => {
  it("has an interactive login, and a token field that is not login-only, so pasting one stays possible", () => {
    expect(adapter.interactiveLogin).toBeTypeOf("function");
    const token = adapter.credentials.fields.find((field) => field.name === "token");
    expect(token).toMatchObject({ secret: true, required: false });
    expect(token?.setBy).toBeUndefined();
  });
});
