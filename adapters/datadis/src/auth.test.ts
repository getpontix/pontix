import { HttpClient, RateLimiter } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { context } from "./__fixtures__/context.js";
import { createAuthFlow, LOGIN_PATH } from "./auth.js";

function client(): HttpClient {
  return new HttpClient({
    baseUrl: "https://datadis.example.test",
    adapterId: "datadis",
    limiter: new RateLimiter(600),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    maxRetries: 0,
  });
}

const TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the Datadis sign-in", () => {
  it("posts the NIF and password as a form and takes the plain-text body as the token", async () => {
    const fetchMock = vi.fn(async () => new Response(`${TOKEN}\n`, { status: 200, headers: { "content-type": "text/plain" } }));
    vi.stubGlobal("fetch", fetchMock);
    const flow = createAuthFlow(client());

    const { token } = await flow.login(context({ nif: "12345678Z", password: "p&ss word" }));

    expect(token).toBe(TOKEN);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://datadis.example.test${LOGIN_PATH}`);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(String(init.body));
    expect(form.get("username")).toBe("12345678Z");
    expect(form.get("password")).toBe("p&ss word");
  });

  it("sends the token as a bearer", () => {
    expect(createAuthFlow(client()).authorize(TOKEN)).toEqual({ authorization: `Bearer ${TOKEN}` });
  });

  it("maps Datadis's HTTP 500 Bad credentials, whatever its case, to auth_failed, posting once", async () => {
    const fetchMock = vi.fn(async () => new Response("Bad credentials", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({ code: "auth_failed", upstreamStatus: 500 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not call any other 500 a wrong password: an outage must not latch the session", async () => {
    const fetchMock = vi.fn(async () => new Response("Internal Server Error", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 500 });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 500 })));
    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({ code: "upstream_unavailable" });
  });

  it("reads the refusal in any case", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("BAD CREDENTIALS", { status: 500 })));
    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({ code: "auth_failed" });
  });

  it("maps a 401 to auth_failed too", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 401 })));
    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({ code: "auth_failed" });
  });

  it("does not turn a 503 or a 429 into a rejected password", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("busy", { status: 503 })));
    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({ code: "upstream_unavailable" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("slow down", { status: 429 })));
    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({ code: "rate_limited" });
  });

  it.each([
    ["an HTML page", "<html>maintenance</html>"],
    ["an empty body", ""],
    ["a token with a space in it", "not a token"],
  ])("calls %s upstream_changed, not a token", async (_name, body) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200 })));
    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it("refuses to post without a credential", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(createAuthFlow(client()).login(context({ nif: "12345678Z" }))).rejects.toMatchObject({ code: "auth_required" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never puts the password in an error message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Bad credentials", { status: 500 })));
    const error = await createAuthFlow(client()).login(context({ nif: "12345678Z", password: "s3cret-pw" })).catch((e: unknown) => e as Error);
    expect(String((error as Error).message)).not.toContain("s3cret-pw");
    expect(String((error as Error).message)).not.toContain("12345678Z");
  });
});
