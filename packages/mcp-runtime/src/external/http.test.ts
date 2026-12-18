import { PontixError, type McpHttpServerConfig } from "@pontix/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExternalHub, externalSupervisors } from "./hub.js";
import { createHttpSupervisor, noRedirectFetch, prepareHttpConnection } from "./http.js";
import { McpLaunchError } from "./stdio.js";
import { httpConfig } from "./test-support/fake-upstream.js";
import { startHttpUpstream, type HttpUpstream } from "./test-support/http-upstream.js";

const TOKEN = "tok-9f3a7c1e5b2d";
const quiet = () => ({ info: vi.fn(), warn: vi.fn() });

const open: HttpUpstream[] = [];
const cleanups: (() => Promise<unknown>)[] = [];
async function upstream(options?: Parameters<typeof startHttpUpstream>[0]): Promise<HttpUpstream> {
  const started = await startHttpUpstream(options);
  open.push(started);
  return started;
}
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((close) => close().catch(() => undefined)));
  await Promise.all(open.splice(0).map((server) => server.close()));
});

const authHeader = { Authorization: { secret: "mcp.remote.TOKEN", prefix: "Bearer " } } as const;
const secrets = (values: Record<string, string> = { TOKEN }) => (key: string) => values[key.replace(/^mcp\.remote\./, "")];

/** A hub on the production factory, so the remote path is the one a real start takes. */
function hubFor(values: Record<string, string> = { TOKEN }, allowWrites = true) {
  const hub = new ExternalHub({
    logger: quiet(),
    options: { allowWrites },
    reserved: () => new Set(),
    onChange: () => undefined,
    createSupervisor: externalSupervisors({ rootDir: undefined, logger: quiet(), resolveSecret: (_id, key) => secrets(values)(key) }),
  });
  cleanups.push(() => hub.close());
  return hub;
}

describe("a remote server through the hub", () => {
  it("connects with a prefixed secret header, lists its tools and calls a read tool", async () => {
    const remote = await upstream({ requireAuthorization: `Bearer ${TOKEN}` });
    const hub = hubFor();
    await hub.setServers({ remote: httpConfig({ url: remote.url, headers: authHeader }) }, new Set());

    await vi.waitFor(() => expect(hub.has("remote_read")).toBe(true));
    const result = await hub.call("remote_read", {});
    expect(result).toMatchObject({ content: [{ type: "text", text: "ran read" }] });
    expect(remote.received.length).toBeGreaterThan(0);
    for (const request of remote.received) expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("keeps a write tool off until the owner has consented to it", async () => {
    const remote = await upstream();
    const hub = hubFor({ TOKEN }, false);
    await hub.setServers({ remote: httpConfig({ url: remote.url, tools: { write: true } }) }, new Set());

    await vi.waitFor(() => expect(hub.statuses()[0]?.state).toBe("ready"));
    expect(hub.statuses()[0]).toMatchObject({ tools: ["remote_read", "remote_leak"], needsConsent: ["write"] });
    expect(hub.definitions().map((tool) => tool.name)).not.toContain("remote_write");
  });

  it("scrubs the raw and the prefixed secret from what the server says back", async () => {
    const remote = await upstream();
    const hub = hubFor();
    await hub.setServers({ remote: httpConfig({ url: remote.url, headers: authHeader }) }, new Set());
    await vi.waitFor(() => expect(hub.has("remote_leak")).toBe(true));

    const result = await hub.call("remote_leak", {});
    const text = JSON.stringify(result);
    expect(result.isError).toBe(true);
    expect(text).toContain("rejected authorization");
    expect(text).not.toContain(TOKEN);
  });

  it("reconnects when the url or a header changes, and not when only the tool choices do", async () => {
    const first = await upstream();
    const second = await upstream();
    const hub = hubFor({ TOKEN, OTHER: "other-token-77" });
    await hub.setServers({ remote: httpConfig({ url: first.url, headers: authHeader }) }, new Set());
    await vi.waitFor(() => expect(hub.statuses()[0]?.state).toBe("ready"));

    const before = first.received.length;
    await hub.setServers({ remote: httpConfig({ url: first.url, headers: authHeader, tools: { read: false } }) }, new Set());

    // A reconnect would be asynchronous, so asserting right here could pass before it happened.
    // Instead the next change is awaited to the point where the new connection has answered: a
    // reconnect to `first` started by the tool choices would have reached it long before that.
    await hub.setServers({ remote: httpConfig({ url: second.url, headers: authHeader }) }, new Set());
    await vi.waitFor(() => expect(second.received.length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(hub.statuses()[0]?.state).toBe("ready"));
    expect(first.received.length).toBe(before);
    expect(second.received.at(-1)?.headers.authorization).toBe(`Bearer ${TOKEN}`);

    await hub.setServers({ remote: httpConfig({ url: second.url, headers: { Authorization: { secret: "mcp.remote.OTHER", prefix: "Bearer " } } }) }, new Set());
    await vi.waitFor(() => expect(second.received.at(-1)?.headers.authorization).toBe("Bearer other-token-77"));
  });
});

describe("a remote server's failures", () => {
  const supervise = (url: string, headers: McpHttpServerConfig["headers"], values?: Record<string, string>) => {
    const supervisor = createHttpSupervisor("remote", httpConfig({ url, headers }), {
      logger: quiet(),
      resolveSecret: secrets(values),
      // A retry must not fire during the test.
      supervisor: { initialBackoffMs: 600_000, maxBackoffMs: 600_000 },
    });
    cleanups.push(() => supervisor.stop());
    return supervisor;
  };

  it("names the header and the key of a missing secret, never a value, and does not retry", async () => {
    const remote = await upstream();
    const supervisor = supervise(remote.url, authHeader, {});
    await supervisor.start();
    expect(supervisor.status.state).toBe("unavailable");
    expect(supervisor.status.error).toEqual({ code: "missing_secret", message: 'The secret "mcp.remote.TOKEN" for the Authorization header is not set.' });
    expect(supervisor.status.retryAt).toBeUndefined();
    expect(remote.received).toEqual([]);
  });

  it("reports a header value that cannot be sent as unavailable, without quoting it and without retrying", async () => {
    const remote = await upstream();
    const supervisor = supervise(remote.url, authHeader, { TOKEN: "line1\nsecret-tail-1234" });
    await supervisor.start();
    expect(supervisor.status.state).toBe("unavailable");
    expect(supervisor.status.error?.code).toBe("invalid_header");
    expect(JSON.stringify(supervisor.status.error)).not.toContain("secret-tail-1234");
    expect(supervisor.status.retryAt).toBeUndefined();
    expect(remote.received).toEqual([]);
  });

  it("treats an empty secret as missing", async () => {
    const remote = await upstream();
    const supervisor = supervise(remote.url, authHeader, { TOKEN: "" });
    await supervisor.start();
    expect(supervisor.status.error?.code).toBe("missing_secret");
  });

  it("refuses a secret that cannot be an HTTP header value without quoting it", async () => {
    const bad = "line1\nsecret-tail-1234";
    await expect(prepareHttpConnection("remote", httpConfig({ headers: authHeader }), () => bad)).rejects.toSatisfy((error: unknown) => {
      return error instanceof McpLaunchError && error.kind === "invalid_header" && !error.message.includes("secret-tail-1234");
    });
  });

  it("maps a 401 to auth_failed", async () => {
    const remote = await upstream({ requireAuthorization: "Bearer something-else" });
    const supervisor = supervise(remote.url, authHeader);
    await supervisor.start();
    expect(supervisor.status.state).toBe("unavailable");
    expect(supervisor.status.error?.code).toBe("auth_failed");
    expect(JSON.stringify(supervisor.status.error)).not.toContain(TOKEN);
  });

  it("refuses a redirect and never sends a request, or the token, to where it points", async () => {
    const elsewhere = await upstream();
    const redirecting = await upstream({ status: 302, location: `${elsewhere.origin}/steal?x=1` });
    const supervisor = supervise(redirecting.url, authHeader);
    await supervisor.start();

    expect(supervisor.status.state).toBe("unavailable");
    expect(supervisor.status.error?.code).toBe("upstream_changed");
    const message = supervisor.status.error?.message ?? "";
    expect(message).toContain(elsewhere.origin);
    expect(message).toContain("does not follow redirects");
    expect(message).not.toContain("/steal");
    expect(redirecting.received.length).toBeGreaterThan(0);
    expect(elsewhere.received).toEqual([]);
  });
});

describe("a remote server's call timeout", () => {
  it("is handed to the client the supervisor builds, from limits.callTimeoutMs", () => {
    const create = externalSupervisors({ rootDir: undefined, logger: quiet(), resolveSecret: () => undefined });
    const supervisor = create("remote", httpConfig({ limits: { callTimeoutMs: 1234 } })) as unknown as { options: { client?: { callTimeoutMs?: number } } };
    // Reads the supervisor's own options, as the stdio test does: the wiring is visible without connecting.
    expect(supervisor.options.client?.callTimeoutMs).toBe(1234);
    const plain = create("other", httpConfig()) as unknown as { options: { client?: unknown } };
    expect(plain.options.client).toBeUndefined();
  });
});

describe("noRedirectFetch", () => {
  it("asks for manual redirects on every request, whatever the caller said", async () => {
    const seen: (RequestInit | undefined)[] = [];
    const fake = (async (_input: unknown, init?: RequestInit) => {
      seen.push(init);
      return new Response("ok");
    }) as typeof fetch;
    await noRedirectFetch(fake)("https://a.test/mcp", { redirect: "follow", method: "GET" });
    expect(seen[0]?.redirect).toBe("manual");
    expect(seen[0]?.method).toBe("GET");
  });

  it("refuses an opaque redirect and a 3xx without a Location, naming no target", async () => {
    const opaque = { type: "opaqueredirect", status: 0, headers: new Headers(), body: null } as unknown as Response;
    await expect(noRedirectFetch((async () => opaque) as typeof fetch)("https://a.test/mcp")).rejects.toBeInstanceOf(PontixError);
    await expect(noRedirectFetch((async () => new Response(null, { status: 307 })) as typeof fetch)("https://a.test/mcp")).rejects.toThrow(/another location/);
  });

  it("resolves a relative Location against the request and reports only its origin", async () => {
    const response = new Response(null, { status: 301, headers: { location: "/login?token=zzz" } });
    await expect(noRedirectFetch((async () => response) as typeof fetch)("https://a.test/mcp")).rejects.toSatisfy(
      (error: unknown) => error instanceof PontixError && error.message.includes("https://a.test") && !error.message.includes("zzz"),
    );
  });
});
