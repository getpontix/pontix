import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PontixError } from "./errors.js";
import { HttpClient } from "./http.js";
import { RateLimiter } from "./rate-limit.js";

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

type Handler = (request: Seen) => { status: number; location?: string; body?: string } | "hang";

/** A real HTTP server on 127.0.0.1; each port is a different origin, which is what a redirect test needs. */
async function listen(handler: Handler): Promise<{ server: Server; origin: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const entry: Seen = {
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      seen.push(entry);
      const answer = handler(entry);
      if (answer === "hang") return;
      response.writeHead(answer.status, answer.location === undefined ? {} : { location: answer.location });
      response.end(answer.body ?? "");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const servers: Server[] = [];
async function start(handler: Handler): Promise<{ origin: string; seen: Seen[] }> {
  const started = await listen(handler);
  servers.push(started.server);
  return started;
}

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function clientFor(baseUrl: string, options: { timeoutMs?: number } = {}): HttpClient {
  return new HttpClient({
    baseUrl,
    adapterId: "fake",
    limiter: new RateLimiter(6_000),
    logger,
    defaultHeaders: { accept: "application/json", "x-api-key": "secret-key", "user-agent": "pontix-test" },
    maxRetries: 0,
    ...options,
  });
}

const SECRET_HEADERS = { "x-api-key": "secret-key", authorization: "Bearer secret", "x-token": "token-value", cookie: "sid=1" };

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

describe("HttpClient following a redirect", () => {
  it("returns the real 3xx with a readable location under manual mode, which is what the rule relies on", async () => {
    const { origin } = await start(() => ({ status: 302, location: "/elsewhere" }));
    const response = await fetch(`${origin}/start`, { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(response.type).toBe("basic");
    expect(response.headers.get("location")).toBe("/elsewhere");
    await response.body?.cancel();
  });

  it("does not send a custom credential header, x-api-key or Authorization to another origin", async () => {
    const other = await start(() => ({ status: 200, body: "ok" }));
    const own = await start(() => ({ status: 302, location: `${other.origin}/landing` }));

    const response = await clientFor(own.origin).request("/start", { headers: SECRET_HEADERS });

    expect(response.status).toBe(200);
    expect(own.seen[0]?.headers["x-api-key"]).toBe("secret-key");
    expect(own.seen[0]?.headers["authorization"]).toBe("Bearer secret");
    expect(other.seen).toHaveLength(1);
    for (const name of Object.keys(SECRET_HEADERS)) expect(other.seen[0]?.headers[name]).toBeUndefined();
  });

  it("names the origin and the withheld headers in the log, never their values", async () => {
    const other = await start(() => ({ status: 200 }));
    const own = await start(() => ({ status: 302, location: `${other.origin}/landing` }));

    await clientFor(own.origin).request("/start");

    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [, fields] = logger.warn.mock.calls[0] as [string, Record<string, unknown>];
    expect(fields["origin"]).toBe(other.origin);
    expect(fields["withheld"]).toEqual(["x-api-key"]);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("secret-key");
  });

  it("still sends accept, accept-language and user-agent to another origin", async () => {
    const other = await start(() => ({ status: 200 }));
    const own = await start(() => ({ status: 302, location: `${other.origin}/landing` }));

    await clientFor(own.origin).request("/start", { headers: { "Accept-Language": "es-ES", ...SECRET_HEADERS } });

    expect(other.seen[0]?.headers["accept"]).toBe("application/json");
    expect(other.seen[0]?.headers["accept-language"]).toBe("es-ES");
    expect(other.seen[0]?.headers["user-agent"]).toBe("pontix-test");
  });

  it("sends every header on a redirect inside the same origin", async () => {
    const own = await start((request) =>
      request.url === "/start" ? { status: 302, location: "/landing" } : { status: 200, body: "ok" },
    );

    const response = await clientFor(own.origin).request("/start", { headers: SECRET_HEADERS });

    expect(response.status).toBe(200);
    expect(own.seen.map((entry) => entry.url)).toEqual(["/start", "/landing"]);
    for (const [name, value] of Object.entries(SECRET_HEADERS)) expect(own.seen[1]?.headers[name]).toBe(value);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("gives the full headers back when a later hop returns to the original origin", async () => {
    const other = await start(() => ({ status: 302, location: `${own.origin}/back` }));
    const own = await start((request) =>
      request.url === "/start" ? { status: 302, location: `${other.origin}/away` } : { status: 200, body: "ok" },
    );

    const response = await clientFor(own.origin).request("/start", { headers: SECRET_HEADERS });

    expect(response.status).toBe(200);
    expect(other.seen[0]?.headers["x-api-key"]).toBeUndefined();
    expect(own.seen[1]?.url).toBe("/back");
    expect(own.seen[1]?.headers["x-api-key"]).toBe("secret-key");
    expect(own.seen[1]?.headers["x-token"]).toBe("token-value");
  });

  it("turns a POST answered 303 into a GET with no body and no content-type", async () => {
    const own = await start((request) =>
      request.url === "/form" ? { status: 303, location: "/done" } : { status: 200, body: "ok" },
    );

    await clientFor(own.origin).request("/form", {
      method: "POST",
      body: "a=1&b=2",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });

    expect(own.seen[0]).toMatchObject({ method: "POST", body: "a=1&b=2" });
    expect(own.seen[1]?.method).toBe("GET");
    expect(own.seen[1]?.body).toBe("");
    expect(own.seen[1]?.headers["content-type"]).toBeUndefined();
  });

  it("turns a POST answered 302 into a GET too", async () => {
    const own = await start((request) =>
      request.url === "/form" ? { status: 302, location: "/done" } : { status: 200 },
    );

    await clientFor(own.origin).request("/form", { method: "POST", body: { a: 1 } });

    expect(own.seen[1]?.method).toBe("GET");
    expect(own.seen[1]?.body).toBe("");
  });

  it("keeps method and body on a 307 inside the same origin", async () => {
    const own = await start((request) =>
      request.url === "/form" ? { status: 307, location: "/again" } : { status: 200 },
    );

    await clientFor(own.origin).request("/form", { method: "POST", body: { a: 1 } });

    expect(own.seen[1]).toMatchObject({ method: "POST", url: "/again", body: '{"a":1}' });
    expect(own.seen[1]?.headers["content-type"]).toBe("application/json");
  });

  it("keeps method and body on a 308 to another origin, with content-type but no credential", async () => {
    const other = await start(() => ({ status: 200 }));
    const own = await start(() => ({ status: 308, location: `${other.origin}/again` }));

    await clientFor(own.origin).request("/form", { method: "POST", body: { a: 1 } });

    expect(other.seen[0]).toMatchObject({ method: "POST", body: '{"a":1}' });
    expect(other.seen[0]?.headers["content-type"]).toBe("application/json");
    expect(other.seen[0]?.headers["x-api-key"]).toBeUndefined();
  });

  it("does not send content-type to another origin once the body is gone", async () => {
    const other = await start(() => ({ status: 200 }));
    const own = await start(() => ({ status: 303, location: `${other.origin}/done` }));

    await clientFor(own.origin).request("/form", {
      method: "POST",
      body: "a=1",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });

    expect(other.seen[0]?.method).toBe("GET");
    expect(other.seen[0]?.headers["content-type"]).toBeUndefined();
  });

  it("returns a 3xx without a location as the response", async () => {
    const own = await start(() => ({ status: 302 }));

    // A 302 is not ok, so the client reports it, with the status the upstream gave.
    await expect(clientFor(own.origin).request("/start")).rejects.toMatchObject({
      code: "upstream_unavailable",
      upstreamStatus: 302,
    });
    expect(own.seen).toHaveLength(1);
  });

  it("stops after 10 redirects with upstream_unavailable", async () => {
    const own = await start(() => ({ status: 302, location: "/loop" }));

    const failure = await clientFor(own.origin).request("/loop").catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PontixError);
    expect(failure).toMatchObject({ code: "upstream_unavailable" });
    // The first send plus ten followed hops.
    expect(own.seen).toHaveLength(11);
  });

  it("follows a chain of exactly 10 redirects", async () => {
    const own = await start((request) => {
      const step = Number(request.url.replace("/step/", "")) || 0;
      return step < 10 ? { status: 302, location: `/step/${step + 1}` } : { status: 200, body: "end" };
    });

    const response = await clientFor(own.origin).request("/step/0");

    expect(await response.text()).toBe("end");
  });

  it("rejects a location that is not http or https, without following it", async () => {
    const own = await start(() => ({ status: 302, location: "file:///etc/passwd" }));

    await expect(clientFor(own.origin).request("/start")).rejects.toMatchObject({ code: "upstream_changed" });
    expect(own.seen).toHaveLength(1);
  });

  it("does not retry a redirect it refused", async () => {
    const own = await start(() => ({ status: 302, location: "data:text/plain,hi" }));
    const retrying = new HttpClient({
      baseUrl: own.origin,
      adapterId: "fake",
      limiter: new RateLimiter(6_000),
      logger,
      maxRetries: 2,
    });

    await expect(retrying.request("/start")).rejects.toMatchObject({ code: "upstream_changed" });
    expect(own.seen).toHaveLength(1);
  });

  it("times out a chain that stalls after a redirect", async () => {
    const own = await start((request) =>
      request.url === "/start" ? { status: 302, location: "/slow" } : "hang",
    );

    const failure = await clientFor(own.origin, { timeoutMs: 150 })
      .request("/start")
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({ code: "upstream_unavailable" });
    expect(own.seen.map((entry) => entry.url)).toEqual(["/start", "/slow"]);
  });

  it("is cancelled by the caller's signal after a redirect", async () => {
    const controller = new AbortController();
    const own = await start((request) => {
      if (request.url === "/start") return { status: 302, location: "/slow" };
      controller.abort();
      return "hang";
    });

    await expect(clientFor(own.origin).request("/start", { signal: controller.signal })).rejects.toMatchObject({
      code: "upstream_unavailable",
      message: expect.stringContaining("cancelled"),
    });
  });
});
