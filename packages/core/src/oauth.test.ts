import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OAuthDeclarationError,
  OAuthExchangeError,
  PendingAuthorizations,
  authorizationUrl,
  checkEndpoints,
  exchangeCode,
  resolveClientId,
  validateOAuthSpec,
} from "./oauth.js";
import type { OAuthSpec } from "./adapter.js";

const SPEC: OAuthSpec = {
  authorizationUrl: "https://accounts.example.test/o/oauth2/v2/auth",
  tokenUrl: "https://oauth.example.test/token",
  scopes: ["https://example.test/scope.a", "https://example.test/scope.b"],
  clientIdField: "clientId",
  clientSecretField: "clientSecret",
  refreshTokenField: "refreshToken",
  extraAuthorizationParams: { prompt: "consent" },
};

const REDIRECT = "http://127.0.0.1:7801/oauth/callback";

function authorization(spec: OAuthSpec = SPEC): URLSearchParams {
  return new URL(
    authorizationUrl(spec, {
      clientId: "client-id.apps.example.test",
      redirectUri: REDIRECT,
      state: "state-value",
      challenge: "challenge-value",
    }),
  ).searchParams;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the authorization URL", () => {
  it("carries every parameter an authorization code request needs", () => {
    const params = authorization();

    expect(params.get("response_type")).toBe("code");
    expect(params.get("client_id")).toBe("client-id.apps.example.test");
    expect(params.get("redirect_uri")).toBe(REDIRECT);
    expect(params.get("scope")).toBe("https://example.test/scope.a https://example.test/scope.b");
    expect(params.get("state")).toBe("state-value");
    expect(params.get("code_challenge")).toBe("challenge-value");
    expect(params.get("code_challenge_method")).toBe("S256");
  });

  it("starts at the endpoint the declaration names", () => {
    const url = new URL(authorizationUrl(SPEC, { clientId: "c", redirectUri: REDIRECT, state: "s", challenge: "h" }));

    expect(`${url.origin}${url.pathname}`).toBe(SPEC.authorizationUrl);
  });

  it("passes the declaration's extra parameters through", () => {
    expect(authorization().get("prompt")).toBe("consent");
  });

  it("does not let an extra parameter overwrite one the protocol owns", () => {
    // A declaration that could move `redirect_uri` would be a way to send an
    // authorization code to someone else's server, so the protocol sets last.
    const hostile: OAuthSpec = {
      ...SPEC,
      extraAuthorizationParams: {
        redirect_uri: "https://attacker.example/steal",
        state: "attacker-state",
        client_id: "attacker-client",
        code_challenge_method: "plain",
        code_challenge: "attacker-challenge",
        response_type: "token",
        scope: "everything",
        prompt: "consent",
      },
    };

    const params = authorization(hostile);

    expect(params.get("redirect_uri")).toBe(REDIRECT);
    expect(params.get("state")).toBe("state-value");
    expect(params.get("client_id")).toBe("client-id.apps.example.test");
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("code_challenge")).toBe("challenge-value");
    expect(params.get("response_type")).toBe("code");
    expect(params.get("scope")).toBe("https://example.test/scope.a https://example.test/scope.b");
    expect(params.getAll("redirect_uri")).toHaveLength(1);
    // Anything that is not a protocol parameter still arrives.
    expect(params.get("prompt")).toBe("consent");
  });
});

describe("the endpoints a declaration names", () => {
  // The authorization URL carries a client id and the token URL carries a
  // client secret. The ordering rule above already treats the declaration as
  // data worth constraining, and this is the rest of that same surface.
  it("accepts two https endpoints", () => {
    expect(() => checkEndpoints(SPEC)).not.toThrow();
  });

  it("refuses an authorization URL that would send the client id in cleartext", () => {
    expect(() => checkEndpoints({ ...SPEC, authorizationUrl: "http://accounts.example.test/auth" })).toThrow(
      OAuthDeclarationError,
    );
  });

  it("refuses a token URL that would send the client secret in cleartext", () => {
    expect(() => checkEndpoints({ ...SPEC, tokenUrl: "http://oauth.example.test/token" })).toThrow(
      OAuthDeclarationError,
    );
  });

  it("refuses a scheme that is not an endpoint at all", () => {
    expect(() => checkEndpoints({ ...SPEC, authorizationUrl: "javascript:alert(1)" })).toThrow(OAuthDeclarationError);
  });

  it("refuses something that is not a URL", () => {
    expect(() => checkEndpoints({ ...SPEC, tokenUrl: "not a url" })).toThrow(OAuthDeclarationError);
  });

  it("refuses to build an authorization URL for an endpoint it would not send a credential to", () => {
    expect(() => authorization({ ...SPEC, authorizationUrl: "http://accounts.example.test/auth" })).toThrow(
      OAuthDeclarationError,
    );
  });

  it("refuses to post to a token endpoint it would not send a credential to", async () => {
    const posted = vi.fn();
    vi.stubGlobal("fetch", posted);

    await expect(
      exchangeCode(
        { ...SPEC, tokenUrl: "http://oauth.example.test/token" },
        { clientId: "id", code: "code", verifier: "verifier", redirectUri: REDIRECT },
      ),
    ).rejects.toBeInstanceOf(OAuthDeclarationError);
    // Refused before the request, not after it.
    expect(posted).not.toHaveBeenCalled();
  });
});

describe("pending authorizations", () => {
  it("derives the challenge as the unpadded base64url SHA-256 of the verifier", () => {
    const { verifier, challenge } = new PendingAuthorizations().begin("gcal");

    // Computed here by hand rather than through the production helper, so a
    // mistake in that helper cannot be agreed with by its own test.
    const expected = createHash("sha256").update(verifier).digest("base64url");

    expect(challenge).toBe(expected);
    expect(challenge).not.toMatch(/[=+/]/);
  });

  it("mints a verifier inside the range RFC 7636 allows, from the unreserved alphabet", () => {
    const { verifier } = new PendingAuthorizations().begin("gcal");

    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
  });

  it("mints at least 32 bytes of state, different every time", () => {
    const pending = new PendingAuthorizations();
    const first = pending.begin("gcal").state;
    const second = pending.begin("gcal").state;

    expect(first).not.toBe(second);
    expect(first).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(first, "base64url").length).toBeGreaterThanOrEqual(32);
  });

  it("redeems a state exactly once, to the module and verifier it was minted for", () => {
    const pending = new PendingAuthorizations();
    const { state, verifier } = pending.begin("gcal");

    expect(pending.redeem(state)).toEqual({ moduleId: "gcal", verifier });
    expect(pending.redeem(state)).toBeUndefined();
  });

  it("hands back the context a state was minted with, once", () => {
    const pending = new PendingAuthorizations();
    const { state, verifier } = pending.begin("notes", undefined, { kind: "mcp" });

    expect(pending.redeem(state)).toEqual({ moduleId: "notes", verifier, context: { kind: "mcp" } });
    expect(pending.redeem(state)).toBeUndefined();
  });

  it("does not redeem a state it never minted", () => {
    expect(new PendingAuthorizations().redeem("never-minted")).toBeUndefined();
  });

  it("does not redeem a state once its time is up, and forgets it", () => {
    let now = 1_000_000;
    const pending = new PendingAuthorizations({ now: () => now, ttlMs: 10 * 60 * 1000 });
    const { state } = pending.begin("gcal");

    now += 10 * 60 * 1000 + 1;

    expect(pending.redeem(state)).toBeUndefined();
    expect(pending.size).toBe(0);
  });

  it("still redeems a state just inside its time", () => {
    let now = 1_000_000;
    const pending = new PendingAuthorizations({ now: () => now, ttlMs: 10 * 60 * 1000 });
    const { state } = pending.begin("gcal");

    now += 10 * 60 * 1000 - 1;

    expect(pending.redeem(state)).toBeDefined();
  });

  it("sweeps what expired, so abandoned sign-ins cannot pile up", () => {
    let now = 0;
    const pending = new PendingAuthorizations({ now: () => now, ttlMs: 1000 });
    for (let attempt = 0; attempt < 5; attempt += 1) pending.begin("gcal");

    now += 1001;
    pending.begin("gcal");

    expect(pending.size).toBe(1);
  });

  it("never holds more than its cap, dropping the oldest first", () => {
    const pending = new PendingAuthorizations({ maxPending: 3 });
    const oldest = pending.begin("gcal").state;
    pending.begin("gcal");
    pending.begin("gcal");
    pending.begin("gcal");

    expect(pending.size).toBe(3);
    expect(pending.redeem(oldest)).toBeUndefined();
  });
});

describe("exchanging the code", () => {
  const PARAMS = {
    clientId: "client-id.apps.example.test",
    code: "code-from-the-provider",
    verifier: "verifier-value",
    redirectUri: REDIRECT,
  };

  function stub(
    handler: (url: string, init: RequestInit) => Response | Promise<Response>,
  ): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => await handler(String(url), init));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

  /** The error a call ends in; a call that succeeds is a failed test, not a value to read. */
  async function failureOf(attempt: Promise<unknown>): Promise<OAuthExchangeError> {
    try {
      await attempt;
    } catch (error) {
      expect(error).toBeInstanceOf(OAuthExchangeError);
      return error as OAuthExchangeError;
    }
    throw new Error("expected the exchange to fail");
  }

  it("posts a form to the token endpoint and returns the refresh token", async () => {
    const fetchMock = stub(() => json({ access_token: "a", refresh_token: "refresh-1" }));

    await expect(exchangeCode(SPEC, PARAMS)).resolves.toEqual({ refreshToken: "refresh-1" });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(SPEC.tokenUrl);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/x-www-form-urlencoded");
    const body = new URLSearchParams(String(init.body));
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("code-from-the-provider");
    expect(body.get("code_verifier")).toBe("verifier-value");
    expect(body.get("client_id")).toBe("client-id.apps.example.test");
    expect(body.get("redirect_uri")).toBe(REDIRECT);
  });

  it("sends the client secret only when there is one", async () => {
    const fetchMock = stub(() => json({ refresh_token: "r" }));

    await exchangeCode(SPEC, PARAMS);
    await exchangeCode(SPEC, { ...PARAMS, clientSecret: "s3cret" });

    const bodies = fetchMock.mock.calls.map(([, init]) => new URLSearchParams(String((init as RequestInit).body)));
    expect(bodies[0]?.has("client_secret")).toBe(false);
    expect(bodies[1]?.get("client_secret")).toBe("s3cret");
  });

  it("encodes a secret that contains characters a form treats as syntax", async () => {
    const fetchMock = stub(() => json({ refresh_token: "r" }));

    await exchangeCode(SPEC, { ...PARAMS, clientSecret: "a&b=c d+e" });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new URLSearchParams(String(init.body)).get("client_secret")).toBe("a&b=c d+e");
  });

  it("says the endpoint refused, and which error it gave, without echoing the response", async () => {
    stub(() => json({ error: "invalid_grant", error_description: "Bad Request, code-from-the-provider" }, 400));

    const failure = await failureOf(exchangeCode(SPEC, PARAMS));

    expect(failure.kind).toBe("refused");
    expect(failure.detail).toBe("invalid_grant");
    expect(failure.message).not.toContain("code-from-the-provider");
  });

  it("does not trust an error code that is not a plain token", async () => {
    stub(() => json({ error: "<script>alert(1)</script>" }, 400));

    const failure = await failureOf(exchangeCode(SPEC, PARAMS));

    expect(failure.kind).toBe("refused");
    expect(failure.detail).toBeUndefined();
  });

  it("tells a 200 with no refresh token apart from a refusal", async () => {
    // What a provider does when a grant already exists and consent was not
    // asked for again. Reporting success here would leave the operator with a
    // connector that looks signed in and cannot sign in.
    stub(() => json({ access_token: "a", expires_in: 3599 }));

    const failure = await failureOf(exchangeCode(SPEC, PARAMS));

    expect(failure.kind).toBe("no_refresh_token");
  });

  it("treats an empty refresh token as none", async () => {
    stub(() => json({ refresh_token: "" }));

    expect((await failureOf(exchangeCode(SPEC, PARAMS))).kind).toBe("no_refresh_token");
  });

  it("treats a 200 that is not JSON as a refusal, not as a missing token", async () => {
    stub(() => new Response("<html>captive portal</html>", { status: 200 }));

    expect((await failureOf(exchangeCode(SPEC, PARAMS))).kind).toBe("refused");
  });

  it("says the endpoint could not be reached when the request itself fails", async () => {
    stub(() => {
      throw new TypeError("fetch failed");
    });

    const failure = await failureOf(exchangeCode(SPEC, PARAMS));

    expect(failure.kind).toBe("unreachable");
  });

  it("says the endpoint could not be reached when the body never arrives", async () => {
    // The timeout and the connection both still apply after the headers. A
    // body that times out or resets is the endpoint not answering, and calling
    // that a refusal would tell the operator their code was rejected when it
    // was never read.
    stub(
      () =>
        ({
          ok: true,
          status: 200,
          text: () => Promise.reject(new DOMException("The operation was aborted.", "TimeoutError")),
        }) as unknown as Response,
    );

    expect((await failureOf(exchangeCode(SPEC, PARAMS))).kind).toBe("unreachable");
  });

  it("still calls a refusal a refusal when the body does arrive", async () => {
    // The other half of the pair above: the distinction is between a body that
    // could not be read and one that was read and says no.
    stub(() => json({ error: "invalid_grant" }, 400));

    expect((await failureOf(exchangeCode(SPEC, PARAMS))).kind).toBe("refused");
  });
});

describe("validating a declaration", () => {
  it("accepts a user-registered client with no fixed redirect, as gcal declares", () => {
    expect(() => validateOAuthSpec(SPEC)).not.toThrow();
  });

  it("accepts a literal public client id with a custom-scheme redirect", () => {
    const { clientIdField: _field, ...rest } = SPEC;

    expect(() => validateOAuthSpec({ ...rest, clientId: "ios", redirectUri: "com.example.app://callback" })).not.toThrow();
  });

  it("refuses a literal client id that is the empty string", () => {
    const { clientIdField: _field, ...rest } = SPEC;

    expect(() => validateOAuthSpec({ ...rest, clientId: "" })).toThrow(/empty string/);
  });

  it("refuses a declaration with neither a client id nor a field for one", () => {
    const { clientIdField: _field, ...rest } = SPEC;

    expect(() => validateOAuthSpec(rest)).toThrow(OAuthDeclarationError);
  });

  it("refuses a declaration with both a client id and a field for one", () => {
    expect(() => validateOAuthSpec({ ...SPEC, clientId: "ios" })).toThrow(OAuthDeclarationError);
  });

  it("refuses an http redirect, which could carry a code to someone else's server", () => {
    expect(() => validateOAuthSpec({ ...SPEC, redirectUri: "http://attacker.example/steal" })).toThrow(
      OAuthDeclarationError,
    );
  });

  it("refuses an https redirect", () => {
    expect(() => validateOAuthSpec({ ...SPEC, redirectUri: "https://attacker.example/steal" })).toThrow(
      OAuthDeclarationError,
    );
  });

  it("refuses a redirect that is not a URL", () => {
    expect(() => validateOAuthSpec({ ...SPEC, redirectUri: "not a url" })).toThrow(OAuthDeclarationError);
  });

  it("accepts a custom-scheme redirect alongside a client id field", () => {
    expect(() => validateOAuthSpec({ ...SPEC, redirectUri: "com.example.app://callback" })).not.toThrow();
  });

  it("refuses the opaque pseudo-schemes that carry code rather than a callback", () => {
    for (const redirectUri of ["javascript:alert(1)", "data:text/html,x", "vbscript:x"]) {
      expect(() => validateOAuthSpec({ ...SPEC, redirectUri }), redirectUri).toThrow(OAuthDeclarationError);
    }
  });

  it("refuses the hierarchical network schemes a code could escape through", () => {
    for (const redirectUri of ["file:///etc/passwd", "ftp://host/x", "ws://host/x", "wss://host/x"]) {
      expect(() => validateOAuthSpec({ ...SPEC, redirectUri }), redirectUri).toThrow(OAuthDeclarationError);
    }
  });
});

describe("resolving the client id", () => {
  const lookup = (field: string): string | undefined => (field === "clientId" ? "stored-id" : undefined);

  it("prefers the literal and never asks the lookup for it", () => {
    const { clientIdField: _field, ...rest } = SPEC;
    const get = vi.fn(lookup);

    expect(resolveClientId({ ...rest, clientId: "ios" }, get)).toBe("ios");
    expect(get).not.toHaveBeenCalled();
  });

  it("reads the declared field when there is no literal", () => {
    expect(resolveClientId({ ...SPEC, clientIdField: "clientId" }, lookup)).toBe("stored-id");
  });

  it("has nothing when it declares neither", () => {
    const { clientIdField: _field, ...rest } = SPEC;

    expect(resolveClientId(rest, lookup)).toBeUndefined();
  });
});

describe("PendingAuthorizations with an account", () => {
  it("carries the account from begin to redeem", () => {
    const pending = new PendingAuthorizations();
    const { state, verifier } = pending.begin("gcal", "work");

    expect(pending.redeem(state)).toEqual({ moduleId: "gcal", verifier, account: "work" });
  });

  it("leaves the account out when none was given", () => {
    const pending = new PendingAuthorizations();
    const { state } = pending.begin("gcal");

    expect(Object.keys(pending.redeem(state) ?? {})).toEqual(["moduleId", "verifier"]);
  });
});
