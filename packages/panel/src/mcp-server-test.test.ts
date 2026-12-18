import { PontixError, type McpHttpServerConfig } from "@pontix/core";
import { McpLaunchError, scrubSecrets } from "@pontix/mcp-runtime";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_TEST_LIMITS, testHttpServer, type McpTestDeps, type TestClient } from "./mcp-server-test.js";

const TOKEN = "tok-unit-5b2d9f3a7c1e";

const CONFIG: McpHttpServerConfig = {
  transport: "http",
  url: "https://mcp.example.test/mcp",
  headers: { Authorization: { secret: "mcp.remote.Authorization", prefix: "Bearer " } },
  enabled: true,
  tools: {},
};

const READ = { name: "read", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } };
const WRITE = { name: "write", inputSchema: { type: "object" } };

/** Deps whose runtime parts are fakes, so only the orchestration of `testHttpServer` is under test. */
function deps(over: { prepare?: McpTestDeps["prepareHttp"]; client?: Partial<TestClient> } = {}) {
  const closed = vi.fn();
  const made: unknown[] = [];
  const value: McpTestDeps = {
    install: () => Promise.reject(new Error("a remote server installs nothing")),
    prepareLaunch: () => Promise.reject(new Error("a remote server launches nothing")),
    prepareHttp: over.prepare ?? (async () => ({ makeTransport: () => ({}) as never, secrets: [TOKEN, `Bearer ${TOKEN}`] })),
    scrub: scrubSecrets,
    isOwnError: (error): error is Error & { readonly kind: string } => error instanceof McpLaunchError,
    createClient: (launch) => {
      made.push(launch);
      return {
        connect: async () => ({ name: "remote", version: "2.0.0" }),
        listTools: async () => [READ, WRITE] as never,
        close: async () => closed(),
        ...over.client,
      };
    },
  };
  return { value, closed, made };
}

const request = () => ({ id: "remote", config: CONFIG, resolveSecret: () => TOKEN, logger: { warn: vi.fn() } });

describe("testHttpServer", () => {
  it("lists the tools without an integrity, resolving headers as the runtime does, and closes", async () => {
    const prepare = vi.fn(async () => ({ makeTransport: () => ({}) as never, secrets: [TOKEN] }));
    const fake = deps({ prepare });
    const req = request();

    const outcome = await testHttpServer(req, fake.value, DEFAULT_TEST_LIMITS);

    expect(outcome).toMatchObject({ ok: true, server: { name: "remote", version: "2.0.0" }, toolCount: 2 });
    expect(outcome).not.toHaveProperty("integrity");
    expect(prepare).toHaveBeenCalledWith("remote", CONFIG, req.resolveSecret);
    expect(fake.made).toHaveLength(1);
    expect(fake.closed).toHaveBeenCalledTimes(1);
    expect(outcome.ok && outcome.tools.map((tool) => [tool.name, tool.access, tool.enabled])).toEqual([
      ["read", "read-only", true],
      ["write", "writes", false],
    ]);
  });

  it("keeps the code of a header that cannot be built, and never connects", async () => {
    const fake = deps({ prepare: () => Promise.reject(new McpLaunchError("missing_secret", 'The secret "mcp.remote.Authorization" for the Authorization header is not set.')) });

    const outcome = await testHttpServer(request(), fake.value, DEFAULT_TEST_LIMITS);

    expect(outcome).toEqual({ ok: false, error: { code: "missing_secret", message: 'The secret "mcp.remote.Authorization" for the Authorization header is not set.' } });
    expect(fake.made).toEqual([]);
    expect(fake.closed).not.toHaveBeenCalled();
  });

  it("keeps the code of the client's own failure and still closes", async () => {
    const fake = deps({ client: { connect: () => Promise.reject(new PontixError("auth_failed", "The server refused the credentials.")) } });

    const outcome = await testHttpServer(request(), fake.value, DEFAULT_TEST_LIMITS);

    expect(outcome).toEqual({ ok: false, error: { code: "auth_failed", message: "The server refused the credentials." } });
    expect(fake.closed).toHaveBeenCalledTimes(1);
  });

  it("cuts every sent secret out of the answer and the log, raw and prefixed", async () => {
    const fake = deps({ client: { connect: () => Promise.reject(new PontixError("upstream_unavailable", `bad Bearer ${TOKEN} and ${TOKEN}`)) } });
    const req = request();

    const outcome = await testHttpServer(req, fake.value, DEFAULT_TEST_LIMITS);

    expect(JSON.stringify(outcome)).not.toContain(TOKEN);
    expect(JSON.stringify(req.logger.warn.mock.calls)).not.toContain(TOKEN);
    expect(outcome).toMatchObject({ ok: false, error: { code: "upstream_unavailable" } });
  });

  it("reports an unexpected error as a fixed message, never its text", async () => {
    const fake = deps({ client: { listTools: () => Promise.reject(new Error(`boom ${TOKEN}`)) } });

    const outcome = await testHttpServer(request(), fake.value, DEFAULT_TEST_LIMITS);

    expect(outcome).toEqual({ ok: false, error: { code: "test_failed", message: "The test could not be completed." } });
  });

  it("times out a server that never answers, and does not wait for a close that never finishes", async () => {
    const fake = deps({ client: { connect: () => new Promise(() => undefined), close: () => new Promise(() => undefined) } });

    const outcome = await testHttpServer(request(), fake.value, { ...DEFAULT_TEST_LIMITS, sessionTimeoutMs: 20, closeTimeoutMs: 20 });

    expect(outcome).toEqual({ ok: false, error: { code: "timeout", message: "The server did not answer in time." } });
  });
});
