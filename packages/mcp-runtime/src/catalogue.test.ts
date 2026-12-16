import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DENY_EVERYTHING, defineAdapter, defineTool, toolFingerprint, type Adapter, type AdapterSession, type McpServerConfig } from "@pontix/core";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CatalogueTool } from "./engine/index.js";
import { FakeUpstream, fakeSupervisors, readOnly, stdioConfig, tool } from "./external/test-support/fake-upstream.js";
import type { ServeOptions } from "./options.js";
import { startModules, type StartedModules } from "./server.js";

/**
 * The catalogue through a real started server: what a caller that is not MCP is
 * offered and what a call through an entry leaves behind, next to what an MCP
 * client gets for the same thing.
 */

const empty = z.object({});

function connector(id = "probe", options: { credential?: boolean } = {}): Adapter<AdapterSession> {
  return defineAdapter<AdapterSession>({
    id,
    displayName: "Probe",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: {
      fields:
        options.credential === true
          ? [{ name: "token", env: `PONTIX_${id.toUpperCase()}_TOKEN`, description: "Token", secret: true, required: true }]
          : [],
    },
    tools: [
      defineTool<AdapterSession, z.ZodTypeAny>({
        name: "greet",
        description: "Greets.",
        input: z.object({ name: z.string() }),
        readOnly: true,
        async execute(_session, input) {
          return { hello: (input as { name: string }).name };
        },
      }),
      defineTool<AdapterSession, typeof empty>({
        name: "people",
        description: "Returns other people.",
        input: empty,
        readOnly: true,
        thirdPartyData: ["names"],
        async execute() {
          return { names: ["Ana"] };
        },
      }),
      defineTool<AdapterSession, typeof empty>({
        name: "send",
        description: "Writes.",
        input: empty,
        readOnly: false,
        async execute() {
          return { sent: true };
        },
      }),
    ] as never,
    async createSession() {
      return { async healthcheck() {}, async close() {} };
    },
  });
}

const dirs: string[] = [];
const teardown: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(teardown.splice(0).map((close) => close().catch(() => undefined)));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function setup(args: { upstreams?: Record<string, FakeUpstream>; servers?: Record<string, McpServerConfig>; adapters?: Adapter<AdapterSession>[]; options?: ServeOptions }) {
  const supervisors = fakeSupervisors(args.upstreams ?? {});
  const started: StartedModules = await startModules(args.adapters ?? [], {
    allowEmpty: true,
    env: {},
    logLevel: "error",
    allowWrites: false,
    mcpServers: args.servers ?? {},
    mcpSupervisors: supervisors.create,
    ...args.options,
  });
  teardown.push(() => started.close());
  const connect = async (): Promise<Client> => {
    const server = started.build();
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    teardown.push(() => client.close());
    return client;
  };
  return { started, connect };
}

const names = (started: StartedModules): string[] => started.catalogue().map((entry) => entry.name).sort();
const find = (started: StartedModules, name: string): CatalogueTool => {
  const entry = started.catalogue().find((candidate) => candidate.name === name);
  if (entry === undefined) throw new Error(`${name} is not in the catalogue`);
  return entry;
};

function statusFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "pontix-catalogue-"));
  dirs.push(dir);
  return join(dir, "status.json");
}

const events = (file: string): Record<string, unknown>[] =>
  (JSON.parse(readFileSync(file, "utf8")) as { events: Record<string, unknown>[] }).events
    .map(({ at: _at, durationMs: _durationMs, ...rest }) => rest)
    .reverse();

describe("what the catalogue lists", () => {
  it("has connector tools and external servers' tools, each with where it lives", async () => {
    const upstream = new FakeUpstream([readOnly("list", { description: "Lists.", inputSchema: { type: "object", properties: { page: { type: "integer" } } } })]);
    const { started } = await setup({ adapters: [connector()], upstreams: { dokploy: upstream }, servers: { dokploy: stdioConfig() } });
    await expect.poll(() => names(started)).toEqual(["dokploy_list", "probe_greet"]);

    expect(find(started, "probe_greet")).toMatchObject({ source: "connector", moduleId: "probe", toolName: "greet", readOnly: true, accounts: ["principal"] });
    expect(find(started, "dokploy_list")).toMatchObject({
      source: "mcp-server",
      moduleId: "dokploy",
      toolName: "list",
      description: "Lists.",
      readOnly: true,
      // The upstream's schema, as it gave it.
      inputJsonSchema: { type: "object", properties: { page: { type: "integer" } } },
    });
    expect(find(started, "dokploy_list")).not.toHaveProperty("accounts");
  });

  it("is built on each call, so a change is in the next one", async () => {
    const { started } = await setup({ adapters: [connector()] });
    const first = started.catalogue();

    await started.setEnabled([]);
    expect(names(started)).toEqual([]);
    await started.setEnabled(["probe"]);

    expect(names(started)).toEqual(["probe_greet"]);
    expect(started.catalogue()).not.toBe(first);
  });

  it("leaves out a module that is switched off, one that is down, and one that is not loaded", async () => {
    const { started } = await setup({
      adapters: [connector("up"), connector("down", { credential: true }), connector("off")],
      options: { enabled: ["up", "down"] },
    });

    expect(names(started)).toEqual(["up_greet"]);
    await started.setEnabled(["up", "off"]);
    expect(names(started)).toEqual(["off_greet", "up_greet"]);
    await started.removeModule("up");
    expect(names(started)).toEqual(["off_greet"]);
  });

  it("follows the third-party consent and the panel's rules, as the MCP list does", async () => {
    const { started, connect } = await setup({ adapters: [connector()], options: { allowWrites: ["probe_send"] } });
    const client = await connect();
    const mcpNames = async () => (await client.listTools()).tools.map((entry) => entry.name).filter((name) => name !== "pontix_status").sort();
    expect(names(started)).toEqual(["probe_greet", "probe_send"]);

    await started.setThirdPartyConsent({ probe: { people: ["names"] } });
    expect(names(started)).toEqual(["probe_greet", "probe_people", "probe_send"]);
    expect(names(started)).toEqual(await mcpNames());

    await started.setThirdPartyConsent({});
    expect(names(started)).toEqual(["probe_greet", "probe_send"]);

    await started.setPermissions(DENY_EVERYTHING);
    expect(names(started)).toEqual([]);
    expect(names(started)).toEqual(await mcpNames());
  });

  it("lists an external server's tool by its own selection and consent rules, and not pontix_status", async () => {
    const deploy = tool("deploy", { description: "Redeploys." });
    const upstream = new FakeUpstream([readOnly("list"), deploy, readOnly("status")]);
    const consent = { deploy: { confirmedAt: "2026-12-14T10:00:00Z", annotations: {}, fingerprint: toolFingerprint(deploy) } };
    const { started } = await setup({
      upstreams: { pontix: upstream, dokploy: new FakeUpstream([readOnly("list"), deploy]) },
      servers: { pontix: stdioConfig(), dokploy: stdioConfig({ tools: { deploy: true } }) },
    });
    await expect.poll(() => started.externalServers().every((server) => server.state === "ready")).toBe(true);
    await expect.poll(() => names(started).length).toBeGreaterThan(0);

    // The write tool is not confirmed; `pontix_status` is the server's own name.
    expect(names(started)).toEqual(["dokploy_list", "pontix_list"]);

    await started.setMcpServers({ pontix: stdioConfig(), dokploy: stdioConfig({ tools: { deploy: true }, writeConsent: consent }) });
    await expect.poll(() => names(started)).toEqual(["dokploy_deploy", "dokploy_list", "pontix_list"]);
    expect(find(started, "dokploy_deploy").readOnly).toBe(false);
  });
});

describe("running a tool through an entry", () => {
  it("gives what an MCP client gets and records the same event, plus who asked", async () => {
    const file = statusFile();
    const { started, connect } = await setup({ adapters: [connector()], options: { statusFile: file } });
    const client = await connect();

    const mcp = (await client.callTool({ name: "probe_greet", arguments: { name: "Ana" } })) as { content: { text: string }[] };
    const result = await find(started, "probe_greet").invoke({ name: "Ana" }, { via: "rest", tokenId: "tok_1" });

    expect(result).toMatchObject({ ok: true, data: { hello: "Ana" }, account: "principal" });
    expect(result.ok && result.json).toBe(mcp.content[0]?.text);
    const [viaMcp, viaEntry] = events(file);
    expect(viaMcp).toEqual({ module: "probe", tool: "probe_greet", outcome: "ok" });
    expect(viaEntry).toEqual({ ...viaMcp, via: "rest", tokenId: "tok_1" });
  });

  it("refuses by the rules as they are now, tells why, and records it", async () => {
    const file = statusFile();
    const { started } = await setup({ adapters: [connector()], options: { statusFile: file } });
    const held = find(started, "probe_greet");

    await started.setPermissions(DENY_EVERYTHING);
    const result = await held.invoke({ name: "Ana" }, { via: "cli" });

    expect(result).toMatchObject({ ok: false, error: { code: "not_supported" }, reason: "blocked" });
    expect(events(file)).toMatchObject([{ tool: "probe_greet", outcome: "error", code: "not_supported", via: "cli" }]);
  });

  it("does not run an entry held across its module being switched off or removed", async () => {
    const { started } = await setup({ adapters: [connector(), connector("other")] });
    const off = find(started, "probe_greet");
    const gone = find(started, "other_greet");
    await started.setEnabled(["other"]);
    await started.removeModule("other");

    for (const held of [off, gone]) {
      expect(await held.invoke({ name: "Ana" })).toMatchObject({ ok: false, error: { code: "upstream_changed" }, reason: "unknown_tool" });
    }
  });

  it("runs the new version through an entry held across a replacement", async () => {
    const { started } = await setup({ adapters: [connector()] });
    const held = find(started, "probe_greet");
    const next = connector();
    const tools = next.tools.map((each) => (each.name === "greet" ? { ...each, execute: async () => ({ hello: "from the new version" }) } : each));
    await started.replaceModule("probe", { ...next, tools } as never);

    expect(await held.invoke({ name: "Ana" })).toMatchObject({ ok: true, data: { hello: "from the new version" } });
  });

  it("goes through an external server with the same check, limit and record as an MCP call", async () => {
    const file = statusFile();
    const upstream = new FakeUpstream([readOnly("get")]);
    upstream.onCall = () => ({ content: [{ type: "text", text: "RESULT-BODY-5521" }] });
    const { started, connect } = await setup({ upstreams: { dokploy: upstream }, servers: { dokploy: stdioConfig() }, options: { statusFile: file } });
    await expect.poll(() => names(started)).toEqual(["dokploy_get"]);
    const client = await connect();

    const mcp = await client.callTool({ name: "dokploy_get", arguments: { id: "ARGUMENT-SECRET-8830" } });
    const result = await find(started, "dokploy_get").invoke({ id: "ARGUMENT-SECRET-8830" }, { via: "rest", tokenId: "tok_9" });

    expect(mcp.content).toEqual([{ type: "text", text: "RESULT-BODY-5521" }]);
    // Content blocks as they came, since the upstream gave nothing structured.
    expect(result).toMatchObject({ ok: true, data: [{ type: "text", text: "RESULT-BODY-5521" }], cached: false });
    expect(upstream.calls).toHaveLength(2);
    const [viaMcp, viaEntry] = events(file);
    expect(viaMcp).toEqual({ module: "dokploy", tool: "dokploy_get", source: "mcp-server", outcome: "ok" });
    expect(viaEntry).toEqual({ ...viaMcp, via: "rest", tokenId: "tok_9" });
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("ARGUMENT-SECRET-8830");
    expect(text).not.toContain("RESULT-BODY-5521");
  });

  it("gives an external result's structured content when it has one", async () => {
    const upstream = new FakeUpstream([readOnly("get")]);
    upstream.onCall = () => ({ content: [{ type: "text", text: '{"n":1}' }], structuredContent: { n: 1 } });
    const { started } = await setup({ upstreams: { dokploy: upstream }, servers: { dokploy: stdioConfig() } });
    await expect.poll(() => names(started)).toEqual(["dokploy_get"]);

    expect(await find(started, "dokploy_get").invoke({})).toMatchObject({ ok: true, data: { n: 1 }, json: '{\n  "n": 1\n}' });
  });

  it("keeps the result cap for a caller that is not MCP", async () => {
    const upstream = new FakeUpstream([readOnly("get")]);
    upstream.onCall = () => ({ content: [{ type: "text", text: "x".repeat(5_000) }] });
    const { started } = await setup({ upstreams: { dokploy: upstream }, servers: { dokploy: stdioConfig({ limits: { maxResultBytes: 1_000 } }) } });
    await expect.poll(() => names(started)).toEqual(["dokploy_get"]);

    const result = await find(started, "dokploy_get").invoke({});
    expect(result.ok && JSON.stringify(result.data).length).toBeLessThan(1_200);
    expect(result.ok && JSON.stringify(result.data)).toContain("truncated");
  });

  it("maps an external failure to a code and a text, and records it", async () => {
    const file = statusFile();
    const upstream = new FakeUpstream([readOnly("boom")]);
    upstream.onCall = () => ({ isError: true, content: [{ type: "text", text: "nope" }] });
    const { started, connect } = await setup({ upstreams: { dokploy: upstream }, servers: { dokploy: stdioConfig() }, options: { statusFile: file } });
    await expect.poll(() => names(started)).toEqual(["dokploy_boom"]);
    const client = await connect();

    const mcp = (await client.callTool({ name: "dokploy_boom", arguments: {} })) as { isError: boolean; content: { text: string }[] };
    const result = await find(started, "dokploy_boom").invoke({}, { via: "cli" });

    expect(result).toEqual({ ok: false, error: { code: "upstream_unavailable" }, message: mcp.content[0]?.text });
    expect(events(file)[1]).toMatchObject({ source: "mcp-server", outcome: "error", code: "upstream_unavailable", via: "cli" });
  });

  it("refuses an entry held after the owner's confirmation stopped covering it, or the tool went", async () => {
    const deploy = tool("deploy", { description: "Redeploys." });
    const consent = { deploy: { confirmedAt: "2026-12-14T10:00:00Z", annotations: {}, fingerprint: toolFingerprint(deploy) } };
    const upstream = new FakeUpstream([deploy, readOnly("list")]);
    const { started } = await setup({
      upstreams: { dokploy: upstream },
      servers: { dokploy: stdioConfig({ tools: { deploy: true }, writeConsent: consent }) },
    });
    await expect.poll(() => names(started)).toEqual(["dokploy_deploy", "dokploy_list"]);
    const held = find(started, "dokploy_deploy");
    const listed = find(started, "dokploy_list");

    await started.setMcpServers({ dokploy: stdioConfig({ tools: { deploy: true } }) });
    expect(await held.invoke({})).toMatchObject({ ok: false, error: { code: "not_supported" }, reason: "needs_consent" });
    expect(upstream.calls).toEqual([]);

    await started.setMcpServers({ dokploy: stdioConfig({ tools: { list: false } }) });
    expect(await listed.invoke({})).toMatchObject({ ok: false, error: { code: "upstream_changed" }, reason: "unknown_tool" });
    expect(upstream.calls).toEqual([]);
  });

  it("refuses arguments that are not an object before anything is sent", async () => {
    const upstream = new FakeUpstream([readOnly("get")]);
    const { started } = await setup({ upstreams: { dokploy: upstream }, servers: { dokploy: stdioConfig() } });
    await expect.poll(() => names(started)).toEqual(["dokploy_get"]);

    expect(await find(started, "dokploy_get").invoke([1])).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await find(started, "dokploy_get").invoke(undefined)).toMatchObject({ ok: true });
    expect(upstream.calls).toHaveLength(1);
  });
});
