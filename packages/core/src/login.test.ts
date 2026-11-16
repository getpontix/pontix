import { afterEach, describe, expect, it, vi } from "vitest";
import type { OAuthSpec } from "./adapter.js";
import { LoginStateError, performLogin, type LoginCapture } from "./login.js";
import { OAuthDeclarationError } from "./oauth.js";

const REDIRECT = "com.example.app://callback";

const SPEC: OAuthSpec = {
  authorizationUrl: "https://auth.example.test/auth",
  tokenUrl: "https://auth.example.test/token",
  scopes: ["openid", "offline_access"],
  clientId: "ios",
  refreshTokenField: "refreshToken",
  redirectUri: REDIRECT,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(): ReturnType<typeof vi.fn> {
  const mock = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ refresh_token: "refresh-1" }), { status: 200 }),
  );
  vi.stubGlobal("fetch", mock);
  return mock;
}

/** A capture that echoes the state the URL carried, like a real sign-in. */
const echoing = (code = "the-code"): LoginCapture =>
  vi.fn(async (url: string) => ({ code, state: new URL(url).searchParams.get("state") as string }));

describe("performLogin", () => {
  it("exchanges the captured code with the right verifier and redirect", async () => {
    const fetchMock = stubFetch();
    const capture = echoing();

    await expect(
      performLogin({ spec: SPEC, clientId: "ios", redirectUri: REDIRECT, capture }),
    ).resolves.toEqual({ refreshToken: "refresh-1" });

    const [authUrl, redirect] = (capture as ReturnType<typeof vi.fn>).mock.calls[0] as [string, string];
    const params = new URL(authUrl).searchParams;
    expect(redirect).toBe(REDIRECT);
    expect(params.get("redirect_uri")).toBe(REDIRECT);
    expect(params.get("client_id")).toBe("ios");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = new URLSearchParams(String(init.body));
    expect(body.get("code")).toBe("the-code");
    expect(body.get("redirect_uri")).toBe(REDIRECT);
    expect(body.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("refuses a state it did not start and never calls the token endpoint", async () => {
    const fetchMock = stubFetch();
    const capture: LoginCapture = async () => ({ code: "c", state: "someone-elses" });

    await expect(
      performLogin({ spec: SPEC, clientId: "ios", redirectUri: REDIRECT, capture }),
    ).rejects.toBeInstanceOf(LoginStateError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["both clientId and clientIdField", { ...SPEC, clientIdField: "clientId" }],
    ["an http redirect", { ...SPEC, redirectUri: "http://127.0.0.1/cb" }],
    ["no redirectUri", (({ redirectUri: _drop, ...rest }) => rest)(SPEC) as OAuthSpec],
  ])("throws before capture for %s", async (_name, spec) => {
    const capture = echoing();
    await expect(
      performLogin({ spec, clientId: "ios", redirectUri: REDIRECT, capture }),
    ).rejects.toBeInstanceOf(OAuthDeclarationError);
    expect(capture).not.toHaveBeenCalled();
  });

  it("throws before capture when the redirect differs from the declared one", async () => {
    const capture = echoing();
    await expect(
      performLogin({ spec: SPEC, clientId: "ios", redirectUri: "com.other.app://callback", capture }),
    ).rejects.toBeInstanceOf(OAuthDeclarationError);
    expect(capture).not.toHaveBeenCalled();
  });
});
