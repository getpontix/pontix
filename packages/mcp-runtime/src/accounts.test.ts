import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  SecretStore,
  defineAdapter,
  defineTool,
  type Adapter,
  type AdapterSession,
  type RateLimiter,
} from "@pontix/core";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { ServeOptions } from "./options.js";
import { buildServer } from "./server.js";
import { unmatchedWriteGrants } from "./tools.js";

/**
 * Several accounts of one connector, through a real MCP client: what a model
 * sees (the argument, the errors) and what each account is actually served.
 */
interface ProbeSession extends AdapterSession {
  readonly password: string;
  calls: number;
}

const empty = z.object({});

function probe(limiters: RateLimiter[] = [], seen: unknown[] = []): Adapter<AdapterSession> {
  const whoami = defineTool<ProbeSession, typeof empty>({
    name: "whoami",
    description: "Reports the credential this session holds.",
    input: empty,
    readOnly: true,
    cacheTtlMs: 60_000,
    async execute(session) {
      session.calls += 1;
      return { password: session.password, calls: session.calls };
    },
  });
  const send = defineTool<ProbeSession, typeof empty>({
    name: "send",
    description: "Writes upstream.",
    input: empty,
    readOnly: false,
    async execute(session) {
      return { sentAs: session.password };
    },
  });
  // Its own `account` belongs to the adapter and has to reach it untouched.
  const owned = defineTool<ProbeSession, z.ZodObject<{ account: z.ZodString }>>({
    name: "owned",
    description: "Has an account argument of its own.",
    input: z.object({ account: z.string() }),
    readOnly: true,
    async execute(session, input) {
      seen.push(input);
      return { password: session.password };
    },
  });
  // Not a plain object schema, so there is nothing to add an argument to.
  const refined = defineTool<ProbeSession, z.ZodTypeAny>({
    name: "refined",
    description: "Input with a refinement.",
    input: z.object({ n: z.number() }).refine((value) => value.n > 0),
    readOnly: true,
    async execute(session) {
      return { password: session.password };
    },
  });

  return defineAdapter<ProbeSession>({
    id: "probe",
    displayName: "Probe",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: {
      fields: [{ name: "password", env: "PONTIX_PROBE_PASSWORD", description: "", secret: true, required: true }],
    },
    tools: [whoami, send, owned, refined] as never,
    async createSession(context) {
      limiters.push(context.limiter);
      return { password: context.credentials["password"] as string, calls: 0, async healthcheck() {}, async close() {} };
    },
  }) as unknown as Adapter<AdapterSession>;
}

const teardown: Array<() => Promise<void>> = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(teardown.splice(0).map((done) => done()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "pontix-accounts-"));
  dirs.push(dir);
  return dir;
}

async function connect(adapter: Adapter<AdapterSession>, options: ServeOptions): Promise<Client> {
  const { server, close } = await buildServer([adapter], options);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  teardown.push(async () => {
    await client.close();
    await close();
  });
  return client;
}

type Result = { isError?: boolean; content: Array<{ text: string }> };

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<Result> {
  return (await client.callTool({ name, arguments: args })) as Result;
}
const body = (result: Result): Record<string, unknown> => JSON.parse(result.content[0]?.text ?? "{}");
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

const TWO = { PONTIX_PROBE_PASSWORD: "prim", PONTIX_PROBE_PASSWORD__WORK: "wk" };

describe("routing a call to an account", () => {
  it("answers as the primary account when none is named, and as the named one otherwise", async () => {
    const client = await connect(probe(), { env: { ...TWO } });

    expect(body(await call(client, "probe_whoami"))["password"]).toBe("prim");
    expect(body(await call(client, "probe_whoami", { account: "default" }))["password"]).toBe("prim");
    expect(body(await call(client, "probe_whoami", { account: "work" }))["password"]).toBe("wk");
  });

  it("adds an optional account argument that names the accounts, without renaming tools", async () => {
    const client = await connect(probe(), { env: { ...TWO }, allowWrites: true });
    const { tools } = await client.listTools();
    const whoami = tools.find((tool) => tool.name === "probe_whoami");

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "pontix_status",
      "probe_owned",
      "probe_refined",
      "probe_send",
      "probe_whoami",
    ]);
    const schema = whoami?.inputSchema as { properties: Record<string, { type: string; description: string }>; required?: string[] };
    expect(schema.properties["account"]?.type).toBe("string");
    expect(schema.properties["account"]?.description).toMatch(/default, work/);
    expect(schema.required ?? []).not.toContain("account");
  });

  it("names the known accounts when asked for one that does not exist", async () => {
    const client = await connect(probe(), { env: { ...TWO } });
    const result = await call(client, "probe_whoami", { account: "nobody" });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/Unknown account "nobody" for probe\. Known accounts: default, work\./);
  });

  it("keeps each account's cached answers to itself", async () => {
    const client = await connect(probe(), { env: { ...TWO } });

    expect(body(await call(client, "probe_whoami"))["calls"]).toBe(1);
    expect(body(await call(client, "probe_whoami"))["calls"]).toBe(1);
    // A different account is a different session and a different cache.
    expect(body(await call(client, "probe_whoami", { account: "work" }))["calls"]).toBe(1);
    expect(body(await call(client, "probe_whoami", { account: "work" }))["password"]).toBe("wk");
  });

  it("shares one rate limiter across the accounts of a module", async () => {
    const limiters: RateLimiter[] = [];
    await connect(probe(limiters), { env: { ...TWO } });

    expect(limiters).toHaveLength(2);
    expect(limiters[0]).toBe(limiters[1]);
  });

  it("takes every account's variables out of the environment", async () => {
    const env: NodeJS.ProcessEnv = { ...TWO, UNRELATED: "kept" };
    await connect(probe(), { env });

    expect(env).toEqual({ UNRELATED: "kept" });
  });

  it("serves a single-account setup as before, with the primary named default", async () => {
    const client = await connect(probe(), { env: { PONTIX_PROBE_PASSWORD: "only" } });
    expect(body(await call(client, "probe_whoami"))["password"]).toBe("only");
    expect((await call(client, "probe_whoami", { account: "work" })).isError).toBe(true);
  });

  it("calls the primary account by the name accounts.json gives it", async () => {
    const dir = scratch();
    const accountsPath = join(dir, "accounts.json");
    writeFileSync(accountsPath, JSON.stringify({ probe: { primary: "personal" } }));
    const client = await connect(probe(), { env: { ...TWO }, accountsPath });

    expect(body(await call(client, "probe_whoami", { account: "personal" }))["password"]).toBe("prim");
    expect(body(await call(client, "probe_whoami"))["password"]).toBe("prim");
    expect((await call(client, "probe_whoami", { account: "default" })).isError).toBe(true);
  });
});

describe("tool inputs the argument cannot be added to", () => {
  it("passes a tool's own account argument through untouched", async () => {
    const seen: unknown[] = [];
    const client = await connect(probe([], seen), { env: { ...TWO } });

    const result = await call(client, "probe_owned", { account: "work" });
    expect(seen).toEqual([{ account: "work" }]);
    // Routed to the primary: the argument is the adapter's, not ours.
    expect(body(result)["password"]).toBe("prim");
  });

  it("serves a non-object input against the primary account and says so", async () => {
    const client = await connect(probe(), { env: { ...TWO } });
    const { tools } = await client.listTools();

    expect(tools.find((tool) => tool.name === "probe_refined")?.description).toMatch(/primary account/);
    expect(body(await call(client, "probe_refined", { n: 1 }))["password"]).toBe("prim");
  });
});

describe("write grants per account", () => {
  it("registers a write tool when any grant matches and refuses the account it does not cover", async () => {
    const client = await connect(probe(), { env: { ...TWO }, allowWrites: ["probe:work"] });
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain("probe_send");

    expect(body(await call(client, "probe_send", { account: "work" }))["sentAs"]).toBe("wk");

    const refused = await call(client, "probe_send");
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toMatch(/Writes are not enabled for account "default" of probe/);
    expect(refused.content[0]?.text).toMatch(/--allow-writes=probe:default/);
  });

  it("lets a tool-level account grant open only that tool for that account", async () => {
    const client = await connect(probe(), { env: { ...TWO }, allowWrites: ["probe_send:work"] });
    expect(body(await call(client, "probe_send", { account: "work" }))["sentAs"]).toBe("wk");
    expect((await call(client, "probe_send")).isError).toBe(true);
  });

  it("lets a grant without an account cover every account", async () => {
    const client = await connect(probe(), { env: { ...TWO }, allowWrites: ["probe"] });
    expect(body(await call(client, "probe_send"))["sentAs"]).toBe("prim");
    expect(body(await call(client, "probe_send", { account: "work" }))["sentAs"]).toBe("wk");
  });

  it("combines grants for several accounts", async () => {
    const client = await connect(probe(), { env: { ...TWO }, allowWrites: ["probe:default", "probe:work"] });
    expect(body(await call(client, "probe_send"))["sentAs"]).toBe("prim");
    expect(body(await call(client, "probe_send", { account: "work" }))["sentAs"]).toBe("wk");
  });

  it("understands the account form when reporting grants that match nothing", () => {
    const adapters = [probe()];
    expect(
      unmatchedWriteGrants(adapters, {
        allowWrites: ["probe:work", "probe_send:work", "ohter:work", "probe:Bad Name", "probe:", "probe_nope:work"],
      }),
    ).toEqual(["ohter:work", "probe:Bad Name", "probe:", "probe_nope:work"]);
  });
});

describe("status and activity per account", () => {
  it("lists every account in pontix_status, additively", async () => {
    const client = await connect(probe(), { env: { ...TWO } });
    const { modules } = body(await call(client, "pontix_status")) as {
      modules: Array<{ state: string; credentials: string[]; accounts: unknown[] }>;
    };

    expect(modules[0]?.state).toBe("ready");
    expect(modules[0]?.credentials).toEqual(["PONTIX_PROBE_PASSWORD"]);
    expect(modules[0]?.accounts).toEqual([
      { name: "default", primary: true, state: "ready" },
      { name: "work", primary: false, state: "ready" },
    ]);
  });

  it("keeps the module up when one account cannot start, and says which", async () => {
    // The primary has no password; the work account does.
    const client = await connect(probe(), { env: { PONTIX_PROBE_PASSWORD__WORK: "wk" } });
    const { modules } = body(await call(client, "pontix_status")) as {
      modules: Array<{ state: string; accounts: Array<{ name: string; state: string; problem?: string }> }>;
    };

    expect(modules[0]?.state).toBe("ready");
    expect(modules[0]?.accounts[0]).toMatchObject({ name: "default", state: "unavailable" });
    expect(modules[0]?.accounts[0]?.problem).toMatch(/Missing required credentials/);
    expect(modules[0]?.accounts[1]).toMatchObject({ name: "work", state: "ready" });

    expect(body(await call(client, "probe_whoami", { account: "work" }))["password"]).toBe("wk");
    const down = await call(client, "probe_whoami");
    expect(down.isError).toBe(true);
    expect(down.content[0]?.text).toMatch(/Account "default" of probe is not available/);
  });

  it("is unavailable, with the same message as before, when its only account cannot start", async () => {
    await expect(buildServer([probe()], { env: {} })).rejects.toThrow(
      /probe: \[auth_required\] Missing required credentials: PONTIX_PROBE_PASSWORD\./,
    );
  });

  it("records the account on activity for every account but the primary", async () => {
    const statusFile = join(scratch(), "status.json");
    const client = await connect(probe(), { env: { ...TWO }, statusFile });
    await call(client, "probe_whoami");
    await call(client, "probe_whoami", { account: "work" });

    const { events } = JSON.parse(readFileSync(statusFile, "utf8")) as {
      events: Array<{ tool: string; account?: string }>;
    };
    expect(events.map((event) => event.account)).toEqual(["work", undefined]);
    expect(Object.keys(events[1] ?? {})).not.toContain("account");
  });
});

describe("accounts that come and go while the server runs", () => {
  const KEY = "0123456789abcdef0123456789abcdef";

  it("starts an added account, serves a removed one no more, and follows a renamed primary", async () => {
    const dir = scratch();
    const secretsPath = join(dir, "secrets.json");
    const accountsPath = join(dir, "accounts.json");
    SecretStore.open(secretsPath, KEY).set("probe", "password", "prim");

    const client = await connect(probe(), { env: {}, secretsPath, secretKey: KEY, accountsPath });
    expect((await call(client, "probe_whoami", { account: "maria" })).isError).toBe(true);

    // What the panel does: add an account, and name the primary one.
    SecretStore.open(secretsPath, KEY).set("probe", "password", "mar", "maria");
    writeFileSync(accountsPath, JSON.stringify({ probe: { primary: "personal" } }));
    // The watcher polls; this waits because the watcher is the mechanism.
    await wait(3_000);

    expect(body(await call(client, "probe_whoami", { account: "maria" }))["password"]).toBe("mar");
    expect(body(await call(client, "probe_whoami", { account: "personal" }))["password"]).toBe("prim");
    const status = body(await call(client, "pontix_status")) as { modules: Array<{ accounts: Array<{ name: string }> }> };
    expect(status.modules[0]?.accounts.map((account) => account.name)).toEqual(["personal", "maria"]);

    SecretStore.open(secretsPath, KEY).forget("probe", undefined, "maria");
    await wait(3_000);

    const gone = await call(client, "probe_whoami", { account: "maria" });
    expect(gone.isError).toBe(true);
    expect(gone.content[0]?.text).toMatch(/Unknown account "maria".*Known accounts: personal\./);
    expect(body(await call(client, "probe_whoami"))["password"]).toBe("prim");
  }, 20_000);
});
