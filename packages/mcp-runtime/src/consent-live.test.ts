import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { defineAdapter, defineTool, type AdapterContext, type AdapterSession } from "@pontix/core";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { serveHttp } from "./http.js";
import type { ServeOptions } from "./options.js";
import { buildServer } from "./server.js";

/**
 * A tool that returns other people's data, allowed from the panel while the
 * server runs: seen the way a client sees it, and without touching accounts.
 */

const KINDS = ["names", "email addresses"];

function padel(kinds: string[] = KINDS) {
  let opened = 0;
  let closed = 0;
  const roster = defineTool<AdapterSession, z.ZodObject<Record<string, never>>>({
    name: "roster",
    description: "Lists the people you play with.",
    input: z.object({}),
    readOnly: true,
    thirdPartyData: kinds,
    async execute() {
      return { people: ["someone else"] };
    },
  });
  const courts = defineTool<AdapterSession, z.ZodObject<Record<string, never>>>({
    name: "courts",
    description: "Lists courts.",
    input: z.object({}),
    readOnly: true,
    async execute() {
      return { courts: 3 };
    },
  });
  const adapter = defineAdapter<AdapterSession>({
    id: "padel",
    displayName: "Padel",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: { fields: [{ name: "token", env: "PONTIX_PADEL_TOKEN", description: "Token", secret: true, required: true }] },
    tools: [roster, courts],
    async createSession(_context: AdapterContext): Promise<AdapterSession> {
      opened += 1;
      return {
        async healthcheck() {},
        async close() {
          closed += 1;
        },
      };
    },
  });
  return { adapter, opened: () => opened, closed: () => closed };
}

const teardown: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(teardown.splice(0).map((close) => close()));
});

async function serve(probe = padel(), options: ServeOptions = {}) {
  const built = await buildServer([probe.adapter], { env: { PONTIX_PADEL_TOKEN: "t" }, ...options });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  let changes = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    changes += 1;
  });
  await Promise.all([built.server.connect(serverTransport), client.connect(clientTransport)]);
  teardown.push(async () => {
    await client.close();
    await built.close();
  });
  const names = async () => (await client.listTools()).tools.map((tool) => tool.name).sort();
  const status = async () => {
    const result = await client.callTool({ name: "pontix_status", arguments: {} });
    const [first] = result.content as Array<{ text: string }>;
    return (JSON.parse(first?.text ?? "{}") as { modules: Array<{ tools: string[] }> }).modules[0]?.tools ?? [];
  };
  return { built, probe, client, names, status, changes: () => changes };
}

describe("consent changing while the server runs", () => {
  it("registers the tool for a connected client, which is told", async () => {
    const served = await serve();
    expect(await served.names()).toEqual(["padel_courts", "pontix_status"]);

    await served.built.setThirdPartyConsent({ padel: { roster: KINDS } });

    await vi.waitFor(() => expect(served.changes()).toBeGreaterThan(0));
    expect(await served.names()).toEqual(["padel_courts", "padel_roster", "pontix_status"]);
    const called = await served.client.callTool({ name: "padel_roster", arguments: {} });
    expect(called.isError).toBeFalsy();
  });

  it("starts serving it when the server starts with the consent", async () => {
    const served = await serve(padel(), { thirdPartyConsent: { padel: { roster: KINDS } } });

    expect(await served.names()).toContain("padel_roster");
  });

  it("removes the tool again when the consent is revoked", async () => {
    const served = await serve(padel(), { thirdPartyConsent: { padel: { roster: KINDS } } });

    await served.built.setThirdPartyConsent({});

    await vi.waitFor(() => expect(served.changes()).toBeGreaterThan(0));
    expect(await served.names()).toEqual(["padel_courts", "pontix_status"]);
  });

  it("leaves the accounts and sessions alone", async () => {
    const served = await serve();

    await served.built.setThirdPartyConsent({ padel: { roster: KINDS } });
    await served.built.setThirdPartyConsent({});

    expect(served.probe.opened()).toBe(1);
    expect(served.probe.closed()).toBe(0);
  });

  it("does not tell the client when nothing it can see changed", async () => {
    const served = await serve();

    await served.built.setThirdPartyConsent({ padel: { courts: ["anything"] }, other: { roster: KINDS } });
    await served.built.setThirdPartyConsent({ padel: { roster: ["names"] } });
    await new Promise((done) => setTimeout(done, 30));

    expect(served.changes()).toBe(0);
    expect(await served.names()).toEqual(["padel_courts", "pontix_status"]);
  });

  it("keeps reporting what is served in the status tool", async () => {
    const served = await serve();
    expect(await served.status()).toEqual(["padel_courts"]);

    await served.built.setThirdPartyConsent({ padel: { roster: KINDS } });
    expect(await served.status()).toEqual(["padel_roster", "padel_courts"]);

    await served.built.setThirdPartyConsent({});
    expect(await served.status()).toEqual(["padel_courts"]);
  });

  it("leaves the flag's allowance in place whatever the consent says", async () => {
    const served = await serve(padel(), { allowThirdPartyData: true });

    await served.built.setThirdPartyConsent({});

    expect(await served.names()).toContain("padel_roster");
    expect(served.changes()).toBe(0);
  });
});

/** A second module with a tool of its own that returns other people's data. */
function module(id: string) {
  const env = `PONTIX_${id.toUpperCase()}_TOKEN`;
  const guarded = defineTool<AdapterSession, z.ZodObject<Record<string, never>>>({
    name: "guarded",
    description: "Lists other people.",
    input: z.object({}),
    readOnly: true,
    thirdPartyData: KINDS,
    async execute() {
      return {};
    },
  });
  const plain = defineTool<AdapterSession, z.ZodObject<Record<string, never>>>({
    name: "plain",
    description: "Lists things.",
    input: z.object({}),
    readOnly: true,
    async execute() {
      return {};
    },
  });
  // The `input` of the tool is read while it is registered, so making that read
  // throw is a registration that fails part-way: `plain` is registered first.
  let broken: "guarded" | "plain" | undefined;
  for (const tool of [guarded, plain]) {
    Object.defineProperty(tool, "input", {
      get() {
        if (broken === tool.name) throw new Error("cannot register");
        return z.object({});
      },
    });
  }
  const adapter = defineAdapter<AdapterSession>({
    id,
    displayName: id,
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: { fields: [{ name: "token", env, description: "Token", secret: true, required: true }] },
    tools: [plain, guarded],
    async createSession(): Promise<AdapterSession> {
      await held;
      return { async healthcheck() {}, async close() {} };
    },
  });
  // While held, a start of this module waits: a slow upstream, on demand.
  let held: Promise<void> = Promise.resolve();
  const holdStart = (): (() => void) => {
    let release = (): void => {};
    held = new Promise((resolve) => (release = resolve));
    return () => {
      held = Promise.resolve();
      release();
    };
  };
  return { adapter, env, breakNext: (tool?: "guarded" | "plain") => void (broken = tool), holdStart };
}

describe("a consent change that cannot be applied to a module", () => {
  type Row = { id: string; state: string; tools: string[]; problem?: string };

  async function serveTwo() {
    const failing = module("flaky");
    const healthy = module("steady");
    const statusFile = join(mkdtempSync(join(tmpdir(), "pontix-consent-")), "status.json");
    teardown.push(async () => rmSync(dirname(statusFile), { recursive: true, force: true }));
    const built = await buildServer([failing.adapter, healthy.adapter], {
      env: { [failing.env]: "t", [healthy.env]: "t" },
      statusFile,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await Promise.all([built.server.connect(serverTransport), client.connect(clientTransport)]);
    teardown.push(async () => {
      await client.close();
      await built.close();
    });
    const names = async () => (await client.listTools()).tools.map((tool) => tool.name).sort();
    const modules = async (): Promise<Row[]> => {
      const result = await client.callTool({ name: "pontix_status", arguments: {} });
      const [first] = result.content as Array<{ text: string }>;
      return (JSON.parse(first?.text ?? "{}") as { modules: Row[] }).modules;
    };
    const reported = (): Row[] => (JSON.parse(readFileSync(statusFile, "utf8")) as { modules: Row[] }).modules;
    return { built, failing, client, names, modules, reported };
  }

  const both = { flaky: { guarded: KINDS }, steady: { guarded: KINDS } };

  it("takes that module down with a visible problem, and still applies the others", async () => {
    const served = await serveTwo();
    served.failing.breakNext("guarded");

    await served.built.setThirdPartyConsent(both);

    // Nothing of the failed module is left, not even the tool that registered
    // before the one that threw; the other module got its new tool.
    expect(await served.names()).toEqual(["pontix_status", "steady_guarded", "steady_plain"]);
    const flaky = (await served.modules()).find((m) => m.id === "flaky");
    expect(flaky).toMatchObject({ state: "unavailable", tools: [] });
    expect(flaky?.problem).toContain("could not be registered");
    // The status file the panel reads says the same, and was updated by the apply.
    expect(served.reported().find((m) => m.id === "flaky")).toMatchObject({ state: "unavailable", tools: [] });
    expect(served.reported().find((m) => m.id === "steady")?.tools).toContain("steady_guarded");
  });

  it("never falls back to the tools it served before the change", async () => {
    const served = await serveTwo();
    await served.built.setThirdPartyConsent(both);
    expect(await served.names()).toContain("flaky_guarded");
    served.failing.breakNext("plain");

    // Revoking `flaky` changes its tools, and re-registering fails: the revoked
    // `flaky_guarded` must not come back as the "previous" set.
    await served.built.setThirdPartyConsent({ steady: { guarded: KINDS } });

    expect(await served.names()).toEqual(["pontix_status", "steady_guarded", "steady_plain"]);
  });

  it("brings the module back on a later successful apply", async () => {
    const served = await serveTwo();
    served.failing.breakNext("guarded");
    await served.built.setThirdPartyConsent(both);
    expect((await served.modules()).find((m) => m.id === "flaky")?.state).toBe("unavailable");

    served.failing.breakNext();
    // The same consent again: it is the operator's intent and nothing differs,
    // yet the module that is down because of it must be started against it.
    await served.built.setThirdPartyConsent(both);

    expect(await served.names()).toEqual(["flaky_guarded", "flaky_plain", "pontix_status", "steady_guarded", "steady_plain"]);
    expect((await served.modules()).find((m) => m.id === "flaky")).toMatchObject({ state: "ready" });
    expect(served.reported().find((m) => m.id === "flaky")?.state).toBe("ready");
  });

  it("keeps the module down, with nothing half-registered, when starting it again fails too", async () => {
    const served = await serveTwo();
    served.failing.breakNext("guarded");
    await served.built.setThirdPartyConsent(both);

    // Still broken: the restart registers `plain` and then throws on `guarded`.
    await served.built.setThirdPartyConsent(both);

    expect(await served.names()).toEqual(["pontix_status", "steady_guarded", "steady_plain"]);
    const flaky = (await served.modules()).find((m) => m.id === "flaky");
    expect(flaky).toMatchObject({ state: "unavailable", tools: [] });
    expect(flaky?.problem).toContain("could not be registered");
  });

  it("applies a revoke before it waits for a module that is slow to start again", async () => {
    const served = await serveTwo();
    served.failing.breakNext("guarded");
    await served.built.setThirdPartyConsent(both);
    expect(await served.names()).toContain("steady_guarded");
    served.failing.breakNext();
    const release = served.failing.holdStart();
    // Released even when an assertion fails, so the held start cannot outlive the test.
    teardown.push(async () => release());

    // Revokes `steady` and restarts `flaky`, whose start now hangs.
    const applying = served.built.setThirdPartyConsent({ flaky: { guarded: KINDS } });
    await vi.waitFor(async () => expect(await served.names()).not.toContain("steady_guarded"));
    expect(await served.names()).not.toContain("flaky_guarded");
    // The status file already says so while the restart still waits.
    expect(served.reported().find((m) => m.id === "steady")?.tools).not.toContain("steady_guarded");

    release();
    await applying;
    expect(await served.names()).toEqual(["flaky_guarded", "flaky_plain", "pontix_status", "steady_plain"]);
  });
});

describe("consent over HTTP", () => {
  it("builds new sessions from the current consent", async () => {
    const hub = await serveHttp([padel().adapter], { env: { PONTIX_PADEL_TOKEN: "t" }, port: 0 });
    const { port } = await hub.listen();
    teardown.push(() => hub.close());
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
    const names = async (): Promise<string[]> => {
      const client = new Client({ name: "http", version: "0.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)) as unknown as Parameters<Client["connect"]>[0]);
      teardown.push(() => client.close());
      return (await client.listTools()).tools.map((tool) => tool.name);
    };

    expect(await names()).not.toContain("padel_roster");
    await hub.setThirdPartyConsent({ padel: { roster: KINDS } });
    expect(await names()).toContain("padel_roster");
  });
});
