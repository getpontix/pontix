import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { DENY_EVERYTHING, NO_PERMISSIONS, defineAdapter, defineTool, parsePermissions, type AdapterSession } from "@pontix/core";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ServeOptions } from "./options.js";
import { buildServer, startModules } from "./server.js";

/**
 * The control panel's rules, seen the way a client sees them, while the server
 * runs: what is listed, what a call is told, what is recorded and who is
 * notified.
 */
const empty = z.object({});
const rules = (value: unknown) => parsePermissions(value).policy;

function connector(id: string, hold?: Promise<void>) {
  const make = (name: string, readOnly: boolean) =>
    defineTool<AdapterSession, typeof empty>({
      name,
      description: name,
      input: empty,
      readOnly,
      async execute() {
        return { ran: name };
      },
    });
  const people = defineTool<AdapterSession, typeof empty>({
    name: "people",
    description: "people",
    input: empty,
    readOnly: true,
    thirdPartyData: ["names"],
    async execute() {
      return { ran: "people" };
    },
  });
  return defineAdapter<AdapterSession>({
    id,
    displayName: id,
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: { fields: [{ name: "token", env: `PONTIX_${id.toUpperCase()}_TOKEN`, description: "Token", secret: true, required: true }] },
    tools: [make("look", true), make("send", false), people] as never,
    async createSession() {
      await hold;
      return { async healthcheck() {}, async close() {} };
    },
  });
}

const dirs: string[] = [];
const teardown: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(teardown.splice(0).map((close) => close()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function serve(options: ServeOptions = {}, hold?: Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "pontix-permissions-"));
  dirs.push(dir);
  const statusFile = join(dir, "status.json");
  const built = await buildServer([connector("alpha"), connector("beta", hold)], {
    env: { PONTIX_ALPHA_TOKEN: "t", PONTIX_BETA_TOKEN: "t" },
    statusFile,
    ...options,
  });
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
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return { isError: result.isError === true, text: ((result.content as Array<{ text: string }>)[0] as { text: string }).text };
  };
  const report = () => JSON.parse(readFileSync(statusFile, "utf8")) as { allowWrites?: unknown; events: Array<Record<string, unknown>> };
  return { built, client, names, call, report, changes: () => changes };
}

describe("permissions given at start", () => {
  it("do not list a tool a rule hides, and list the rest", async () => {
    const served = await serve({ permissions: rules({ alpha: { deny: [{ tool: "look" }] } }) });

    expect(await served.names()).toEqual(["beta_look", "pontix_status"]);
  });

  it("serve a write tool a panel grant opens, and refuse it on another account", async () => {
    const served = await serve({
      env: { PONTIX_ALPHA_TOKEN: "t", PONTIX_ALPHA_TOKEN__WORK: "t", PONTIX_BETA_TOKEN: "t" },
      permissions: rules({ alpha: { allowWrites: [{ tool: "send", account: "@primary" }] } }),
    });

    expect(await served.names()).toEqual(["alpha_look", "alpha_send", "beta_look", "pontix_status"]);
    expect(await served.call("alpha_send")).toEqual({ isError: false, text: expect.stringContaining("send") });
    expect(await served.call("alpha_send", { account: "work" })).toEqual({
      isError: true,
      text: expect.stringContaining('Writes are not enabled for account "work" of alpha'),
    });
  });

  it("tell a client the operator blocked an account's call, and record it", async () => {
    const served = await serve({ permissions: rules({ alpha: { deny: [{ account: "@primary" }] } }) });

    expect(await served.names()).toContain("alpha_look");
    const answer = await served.call("alpha_look");

    expect(answer).toEqual({
      isError: true,
      text: '[not_supported] The operator blocked alpha_look for account "principal" in the control panel.',
    });
    expect(served.report().events[0]).toMatchObject({ module: "alpha", tool: "alpha_look", outcome: "error", code: "not_supported" });
  });

  it("log the reason a tool is not served: the operator's block, or rules that could not be read", async () => {
    const lines: string[] = [];
    const write = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string) => (lines.push(String(chunk)), true)) as never);
    try {
      await serve({ permissions: rules({ alpha: { deny: [{ tool: "look" }] } }) });
      await serve({ permissions: rules({ beta: "nonsense" }) });
    } finally {
      write.mockRestore();
    }

    expect(lines.some((line) => line.includes("blocked in the control panel") && line.includes("alpha_look"))).toBe(true);
    expect(lines.some((line) => line.includes("could not be read, so it is blocked; fix panel.json") && line.includes("beta_look"))).toBe(true);
  });

  it("serve nothing from any connector when the policy is the unreadable-file one, and still serve pontix_status", async () => {
    const served = await serve({ permissions: DENY_EVERYTHING });

    expect(await served.names()).toEqual(["pontix_status"]);
  });
});

describe("permissions changing while the server runs", () => {
  it("remove a tool and tell the client, then bring it back", async () => {
    const served = await serve();
    expect(await served.names()).toEqual(["alpha_look", "beta_look", "pontix_status"]);

    await served.built.setPermissions(rules({ alpha: { deny: [{ tool: "look" }] } }));
    await vi.waitFor(() => expect(served.changes()).toBeGreaterThan(0));
    expect(await served.names()).toEqual(["beta_look", "pontix_status"]);

    await served.built.setPermissions(NO_PERMISSIONS);
    expect(await served.names()).toEqual(["alpha_look", "beta_look", "pontix_status"]);
  });

  it("list a write tool a grant opens and take it away when the grant goes", async () => {
    const served = await serve();

    await served.built.setPermissions(rules({ beta: { allowWrites: [{ tool: "send", account: "@primary" }] } }));
    expect(await served.names()).toContain("beta_send");
    expect(await served.call("beta_send")).toMatchObject({ isError: false });

    await served.built.setPermissions(undefined);
    expect(await served.names()).not.toContain("beta_send");
  });

  it("refuse the very next call, with no tool list change, when a rule is about an account", async () => {
    const served = await serve();
    expect(await served.call("alpha_look")).toMatchObject({ isError: false });

    await served.built.setPermissions(rules({ alpha: { deny: [{ account: "@primary" }] } }));

    expect(await served.names()).toContain("alpha_look");
    expect(await served.call("alpha_look")).toMatchObject({ isError: true, text: expect.stringContaining("blocked alpha_look") });
  });

  it("do not tell the client when nothing it can see changed", async () => {
    const served = await serve();

    await served.built.setPermissions(rules({ alpha: { deny: [{ account: "work" }] }, other: { deny: [{}] } }));
    await served.built.setPermissions(rules({ alpha: { deny: [{ account: "work" }, { tool: "gone" }] } }));
    await new Promise((done) => setTimeout(done, 30));

    expect(served.changes()).toBe(0);
  });

  it("register again only the module whose tools changed", async () => {
    const served = await serve();
    const registered: string[] = [];
    const register = served.built.server.registerTool.bind(served.built.server) as (name: string, ...rest: never[]) => unknown;
    vi.spyOn(served.built.server, "registerTool").mockImplementation(((name: string, ...rest: never[]) => {
      registered.push(name);
      return register(name, ...rest);
    }) as never);

    await served.built.setPermissions(rules({ alpha: { deny: [{ tool: "look" }] } }));
    await served.built.setPermissions(rules({ alpha: { deny: [{ tool: "look" }] }, beta: { deny: [{ account: "work" }] } }));

    expect(registered).toEqual([]);
    await served.built.setPermissions(NO_PERMISSIONS);

    // alpha got its tool back and was registered again; beta never was.
    expect(registered).toEqual(["alpha_look"]);
    expect(await served.call("beta_look")).toMatchObject({ isError: false });
  });

  it("deny wins over the server flag, live", async () => {
    const served = await serve({ allowWrites: true });
    expect(await served.names()).toContain("alpha_send");

    await served.built.setPermissions(rules({ alpha: { deny: [{ access: "write" }] } }));

    expect(await served.names()).not.toContain("alpha_send");
    expect(await served.names()).toContain("beta_send");
  });
});

describe("a change that arrives while a module is slow to start", () => {
  it("refuses a call on a running module at once, not after the start finishes", async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>((done) => (release = done));
    // beta is not enabled yet, so its session is only opened when it is switched on.
    const served = await serve({ enabled: ["alpha"] }, hold);
    expect(await served.call("alpha_look")).toMatchObject({ isError: false });

    const starting = served.built.setEnabled(["alpha", "beta"]);
    const denying = served.built.setPermissions(rules({ alpha: { deny: [{ account: "@primary" }] } }));

    // The start is still hanging, so the queued reconcile has not run.
    expect(await served.call("alpha_look")).toMatchObject({ isError: true, text: expect.stringContaining("blocked alpha_look") });

    release();
    await Promise.all([starting, denying]);
    expect(await served.call("alpha_look")).toMatchObject({ isError: true });
  });

  it("does the same for a withdrawn third-party consent", async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>((done) => (release = done));
    const served = await serve({ enabled: ["alpha"], thirdPartyConsent: { alpha: { people: ["names"] } } }, hold);
    expect(await served.call("alpha_people")).toMatchObject({ isError: false });

    const starting = served.built.setEnabled(["alpha", "beta"]);
    const withdrawing = served.built.setThirdPartyConsent({});

    expect(await served.call("alpha_people")).toMatchObject({ isError: true });
    release();
    await Promise.all([starting, withdrawing]);
  });

  it("does not leave a module on a policy that came and went: A, then B while it registers, then A", async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>((done) => (release = done));
    const served = await serve({ enabled: ["alpha"], thirdPartyConsent: { beta: { people: ["names"] } } }, hold);
    const registerTool = served.built.server.registerTool.bind(served.built.server) as (name: string, ...rest: never[]) => unknown;
    let flipped = false;
    vi.spyOn(served.built.server, "registerTool").mockImplementation(((name: string, ...rest: never[]) => {
      // beta registers under B; the operator is back on A before the queue gets to it.
      if (name === "beta_look" && !flipped) {
        flipped = true;
        void served.built.setPermissions(NO_PERMISSIONS);
      }
      return registerTool(name, ...rest);
    }) as never);

    const starting = served.built.setEnabled(["alpha", "beta"]);
    const denying = served.built.setPermissions(rules({ beta: { deny: [{ tool: "people" }] } }));
    release();
    await Promise.all([starting, denying]);
    await vi.waitFor(async () => expect(await served.names()).toContain("beta_people"));

    expect(flipped).toBe(true);
    expect(await served.names()).toEqual(["alpha_look", "beta_look", "beta_people", "pontix_status"]);
  });

  it("brings a session opened under a policy that came and went back to the current tools", async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>((done) => (release = done));
    const started = await startModules([connector("alpha"), connector("beta", hold)], {
      env: { PONTIX_ALPHA_TOKEN: "t", PONTIX_BETA_TOKEN: "t" },
      enabled: ["alpha"],
    });
    teardown.push(() => started.close());

    const starting = started.setEnabled(["alpha", "beta"]);
    const denying = started.setPermissions(rules({ alpha: { deny: [{ tool: "look" }] } }));
    // Connected while the deny is live and its reconcile still waits for beta.
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "late", version: "0.0.0" });
    await Promise.all([started.build().connect(serverTransport), client.connect(clientTransport)]);
    teardown.push(() => client.close());
    const names = async () => (await client.listTools()).tools.map((tool) => tool.name);
    expect(await names()).not.toContain("alpha_look");

    const allowing = started.setPermissions(NO_PERMISSIONS);
    release();
    await Promise.all([starting, denying, allowing]);

    expect(await names()).toContain("alpha_look");
  });

  it("ends on the last policy when two are set quickly", async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>((done) => (release = done));
    const served = await serve({ enabled: ["alpha"] }, hold);

    const starting = served.built.setEnabled(["alpha", "beta"]);
    const first = served.built.setPermissions(rules({ alpha: { deny: [{ tool: "look" }] } }));
    const second = served.built.setPermissions(NO_PERMISSIONS);
    release();
    await Promise.all([starting, first, second]);

    expect(await served.names()).toEqual(["alpha_look", "beta_look", "pontix_status"]);
    expect(await served.call("alpha_look")).toMatchObject({ isError: false });
  });
});

describe("what the status file says about the flag", () => {
  it("says nothing is open by the flag when it was not given", async () => {
    const served = await serve();
    await served.call("alpha_look");

    expect(served.report().allowWrites).toBe(false);
  });

  it("says what the flag opens, as typed", async () => {
    const served = await serve({ allowWrites: ["alpha:work", "beta_send"] });
    await served.call("alpha_look");

    expect(served.report().allowWrites).toEqual(["alpha:work", "beta_send"]);
  });

  it("says every write tool is open for a bare flag", async () => {
    const served = await serve({ allowWrites: true });
    await served.call("alpha_look");

    expect(served.report().allowWrites).toBe(true);
  });
});
