import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  PontixError,
  SecretStore,
  defineAdapter,
  defineTool,
  type Adapter,
  type AdapterSession,
  type RateLimiter,
} from "@pontix/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ServeOptions } from "./options.js";
import { buildServer, startModules } from "./server.js";
import { isTransient } from "./runtime.js";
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
/** Polls until the check passes or the deadline does: the watcher is the mechanism, its timing is not. */
async function until(check: () => Promise<boolean>, deadlineMs = 15_000): Promise<void> {
  const end = Date.now() + deadlineMs;
  while (Date.now() < end) {
    if (await check().catch(() => false)) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error("the expected state did not arrive before the deadline");
}

const TWO = { PONTIX_PROBE_PASSWORD: "prim", PONTIX_PROBE_PASSWORD__WORK: "wk" };

describe("routing a call to an account", () => {
  it("answers as the primary account when none is named, and as the named one otherwise", async () => {
    const client = await connect(probe(), { env: { ...TWO } });

    expect(body(await call(client, "probe_whoami"))["password"]).toBe("prim");
    expect(body(await call(client, "probe_whoami", { account: "principal" }))["password"]).toBe("prim");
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
    expect(schema.properties["account"]?.description).toMatch(/principal, work/);
    expect(schema.required ?? []).not.toContain("account");
  });

  it("names the known accounts when asked for one that does not exist", async () => {
    const client = await connect(probe(), { env: { ...TWO } });
    const result = await call(client, "probe_whoami", { account: "nobody" });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/Unknown account "nobody" for probe\. Known accounts: principal, work\./);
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

  it("serves a single-account setup as before, with the primary named principal", async () => {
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
    // The old name still reaches the primary, whatever it is called now.
    expect(body(await call(client, "probe_whoami", { account: "default" }))["password"]).toBe("prim");
  });

  it("keeps accepting default for the primary account, so older agents and scripts work", async () => {
    const client = await connect(probe(), { env: { ...TWO } });
    expect(body(await call(client, "probe_whoami", { account: "default" }))["password"]).toBe("prim");
    expect(body(await call(client, "probe_whoami", { account: "default" }))["calls"]).toBe(1);
    // Said once, in the tool's own description of the argument.
    const { tools } = await client.listTools();
    const schema = tools.find((tool) => tool.name === "probe_whoami")?.inputSchema as {
      properties: Record<string, { description: string }>;
    };
    expect(schema.properties["account"]?.description).toMatch(/"default" also means the primary/);
  });

  it("serves a real account called default as itself, not as the primary", async () => {
    const env = { PONTIX_PROBE_PASSWORD: "prim", PONTIX_PROBE_PASSWORD__DEFAULT: "real" };
    const client = await connect(probe(), { env });
    expect(body(await call(client, "probe_whoami", { account: "default" }))["password"]).toBe("real");
    expect(body(await call(client, "probe_whoami"))["password"]).toBe("prim");
    expect(body(await call(client, "probe_whoami", { account: "principal" }))["password"]).toBe("prim");
  });

  it("calls the primary default while a named account already has the name principal", async () => {
    const env = { PONTIX_PROBE_PASSWORD: "prim", PONTIX_PROBE_PASSWORD__PRINCIPAL: "named" };
    const client = await connect(probe(), { env });
    expect(body(await call(client, "probe_whoami", { account: "principal" }))["password"]).toBe("named");
    expect(body(await call(client, "probe_whoami", { account: "default" }))["password"]).toBe("prim");
    expect(body(await call(client, "probe_whoami"))["password"]).toBe("prim");
    const status = JSON.parse((await call(client, "pontix_status")).content[0]?.text ?? "{}") as {
      modules: { accounts: { name: string; primary: boolean }[] }[];
    };
    expect(status.modules[0]?.accounts).toEqual([
      expect.objectContaining({ name: "default", primary: true }),
      expect.objectContaining({ name: "principal", primary: false }),
    ]);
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
    expect(refused.content[0]?.text).toMatch(/Writes are not enabled for account "principal" of probe/);
    expect(refused.content[0]?.text).toMatch(/--allow-writes=probe:principal/);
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
    const client = await connect(probe(), { env: { ...TWO }, allowWrites: ["probe:principal", "probe:work"] });
    expect(body(await call(client, "probe_send"))["sentAs"]).toBe("prim");
    expect(body(await call(client, "probe_send", { account: "work" }))["sentAs"]).toBe("wk");
  });

  it("keeps a grant written as probe:default covering the primary account", async () => {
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
      { name: "principal", primary: true, state: "ready" },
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
    expect(modules[0]?.accounts[0]).toMatchObject({ name: "principal", state: "unavailable" });
    expect(modules[0]?.accounts[0]?.problem).toMatch(/Missing required credentials/);
    expect(modules[0]?.accounts[1]).toMatchObject({ name: "work", state: "ready" });

    expect(body(await call(client, "probe_whoami", { account: "work" }))["password"]).toBe("wk");
    const down = await call(client, "probe_whoami");
    expect(down.isError).toBe(true);
    expect(down.content[0]?.text).toMatch(/Account "principal" of probe is not available/);
  });

  it("is unavailable, naming the missing credential, when its only account cannot start", async () => {
    const { modules, close } = await buildServer([probe()], { env: {} });
    try {
      expect(modules()[0]?.problem).toMatch(
        /\[auth_required\] Missing required credentials: PONTIX_PROBE_PASSWORD\./,
      );
    } finally {
      await close();
    }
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

describe("what the status file says write grants are bound to", () => {
  it("reports the primary's name at start and whether `default` meant it, so a reader need not guess", async () => {
    const statusFile = join(scratch(), "status.json");
    await connect(probe(), { env: { ...TWO }, statusFile });

    const { modules } = JSON.parse(readFileSync(statusFile, "utf8")) as {
      modules: { id: string; writeBinding?: { primary: string; legacyDefault: boolean } }[];
    };

    expect(modules.find((module) => module.id === "probe")?.writeBinding).toEqual({ primary: "principal", legacyDefault: true });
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
    await until(async () => body(await call(client, "probe_whoami", { account: "maria" }))["password"] === "mar");
    await until(async () => body(await call(client, "probe_whoami", { account: "personal" }))["password"] === "prim");

    expect(body(await call(client, "probe_whoami", { account: "maria" }))["password"]).toBe("mar");
    expect(body(await call(client, "probe_whoami", { account: "personal" }))["password"]).toBe("prim");
    const status = body(await call(client, "pontix_status")) as { modules: Array<{ accounts: Array<{ name: string }> }> };
    expect(status.modules[0]?.accounts.map((account) => account.name)).toEqual(["personal", "maria"]);

    SecretStore.open(secretsPath, KEY).forget("probe", undefined, "maria");
    await until(async () => (await call(client, "probe_whoami", { account: "maria" })).isError === true);

    const gone = await call(client, "probe_whoami", { account: "maria" });
    expect(gone.isError).toBe(true);
    expect(gone.content[0]?.text).toMatch(/Unknown account "maria".*Known accounts: personal\./);
    expect(body(await call(client, "probe_whoami"))["password"]).toBe("prim");
  }, 20_000);
});

describe("write grants and a renamed primary", () => {
  const KEY = "0123456789abcdef0123456789abcdef";
  type Status = { modules: Array<{ state: string; problem?: string; conflicts?: string[]; accounts: Array<{ name: string }> }> };

  it("keeps a grant on the slot it named at start, however the primary is renamed", async () => {
    const dir = scratch();
    const secretsPath = join(dir, "secrets.json");
    const accountsPath = join(dir, "accounts.json");
    writeFileSync(accountsPath, JSON.stringify({ probe: { primary: "personal" } }));
    SecretStore.open(secretsPath, KEY).set("probe", "password", "prim");
    SecretStore.open(secretsPath, KEY).set("probe", "password", "mar", "maria");

    const client = await connect(probe(), {
      env: {},
      secretsPath,
      secretKey: KEY,
      accountsPath,
      allowWrites: ["probe:maria"],
    });
    expect(body(await call(client, "probe_send", { account: "maria" }))["sentAs"]).toBe("mar");
    expect((await call(client, "probe_send", { account: "personal" })).isError).toBe(true);

    // The primary is now also called maria (a hand edit: the panel refuses it).
    writeFileSync(accountsPath, JSON.stringify({ probe: { primary: "maria" } }));
    await until(async () => {
      const status = body(await call(client, "pontix_status")) as Status;
      return status.modules[0]?.accounts[0]?.name === "maria";
    });
    // The primary did not gain the right the other maria was given.
    const refused = await call(client, "probe_send", { account: "maria" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toMatch(/Writes are not enabled for account "maria"/);

    // Moved out of the way, the real maria slot still holds its grant and the primary still has none.
    writeFileSync(accountsPath, JSON.stringify({ probe: { primary: "sam" } }));
    await until(async () => body(await call(client, "probe_send", { account: "maria" }))["sentAs"] === "mar");
    expect((await call(client, "probe_send", { account: "sam" })).isError).toBe(true);
  }, 40_000);

  it("says so when an account carries the primary's name, instead of dropping it silently", async () => {
    const dir = scratch();
    const secretsPath = join(dir, "secrets.json");
    const accountsPath = join(dir, "accounts.json");
    SecretStore.open(secretsPath, KEY).set("probe", "password", "prim");
    SecretStore.open(secretsPath, KEY).set("probe", "password", "mar", "maria");
    const client = await connect(probe(), { env: {}, secretsPath, secretKey: KEY, accountsPath });
    const before = body(await call(client, "pontix_status")) as Status;
    expect(before.modules[0]).not.toHaveProperty("conflicts");

    writeFileSync(accountsPath, JSON.stringify({ probe: { primary: "maria" } }));
    await until(async () => {
      const status = body(await call(client, "pontix_status")) as Status;
      return status.modules[0]?.conflicts?.[0] === "maria";
    });
  }, 40_000);
});

describe("a module whose last serving account goes away", () => {
  const KEY = "0123456789abcdef0123456789abcdef";

  it("is reported unavailable instead of ready", async () => {
    const dir = scratch();
    const secretsPath = join(dir, "secrets.json");
    // The primary has no password; the only account that works is a secondary one.
    SecretStore.open(secretsPath, KEY).set("probe", "password", "wk", "work");
    const client = await connect(probe(), { env: {}, secretsPath, secretKey: KEY, accountsPath: join(dir, "accounts.json") });
    type Status = { modules: Array<{ state: string; problem?: string }> };
    expect(((body(await call(client, "pontix_status")) as Status).modules[0] ?? {}).state).toBe("ready");

    SecretStore.open(secretsPath, KEY).forget("probe", undefined, "work");
    await until(async () => ((body(await call(client, "pontix_status")) as Status).modules[0] ?? {}).state === "unavailable");
    const module = (body(await call(client, "pontix_status")) as Status).modules[0];
    expect(module?.problem).toMatch(/Missing required credentials/);
  }, 40_000);
});

describe("an account removed while a call is using it", () => {
  const KEY = "0123456789abcdef0123456789abcdef";

  it("refuses new calls at once and closes the session only after the running call returns", async () => {
    const dir = scratch();
    const secretsPath = join(dir, "secrets.json");
    SecretStore.open(secretsPath, KEY).set("gate", "password", "prim");
    SecretStore.open(secretsPath, KEY).set("gate", "password", "wk", "work");

    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    const closed: string[] = [];
    const hold = defineTool<ProbeSession, typeof empty>({
      name: "hold",
      description: "Waits to be released.",
      input: empty,
      readOnly: true,
      async execute(session) {
        await held;
        return { password: session.password, closedWhenDone: closed.includes(session.password) };
      },
    });
    const adapter = defineAdapter<ProbeSession>({
      id: "gate",
      displayName: "Gate",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: {
        fields: [{ name: "password", env: "PONTIX_GATE_PASSWORD", description: "", secret: true, required: true }],
      },
      tools: [hold] as never,
      async createSession(context) {
        const password = context.credentials["password"] as string;
        return { password, calls: 0, async healthcheck() {}, async close() { closed.push(password); } };
      },
    }) as unknown as Adapter<AdapterSession>;

    const client = await connect(adapter, { env: {}, secretsPath, secretKey: KEY });
    const running = call(client, "gate_hold", { account: "work" });
    // Let the call take its lease before the account goes away.
    await new Promise((done) => setTimeout(done, 200));

    SecretStore.open(secretsPath, KEY).forget("gate", undefined, "work");
    // Polled through the status, not the tool: a call to the account that
    // still exists would wait on the gate too.
    await until(async () => {
      const status = body(await call(client, "pontix_status")) as { modules: Array<{ accounts: Array<{ name: string }> }> };
      return status.modules[0]?.accounts.length === 1;
    });

    const refused = await call(client, "gate_hold", { account: "work" });
    expect(refused.content[0]?.text).toMatch(/Unknown account "work"/);
    expect(closed).not.toContain("wk");

    release();
    expect(body(await running)["password"]).toBe("wk");
    await until(async () => closed.includes("wk"));
    expect(closed).not.toContain("prim");
  }, 30_000);
});

describe("what a change in the store reconnects", () => {
  const KEY = "0123456789abcdef0123456789abcdef";

  it("starts a module that gave up waiting once its credentials land in the store", async () => {
    // The panel's browser sign-in: the module is switched on with nothing
    // stored, its bounded retries run out, and only then is the token written.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const dir = scratch();
    const secretsPath = join(dir, "secrets.json");
    SecretStore.open(secretsPath, KEY).set("other", "token", "unrelated");
    const started = await startModules([probe()], { env: {}, secretsPath, secretKey: KEY });
    try {
      expect(started.modules()[0]?.state).toBe("unavailable");
      await vi.advanceTimersByTimeAsync(30 * 60_000);
      expect(started.modules()[0]?.state).toBe("unavailable");

      SecretStore.open(secretsPath, KEY).set("probe", "password", "signed-in");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(started.modules()[0]?.state).toBe("ready");
    } finally {
      vi.useRealTimers();
      await started.close();
    }
  });

  it("logs in again only for an account whose own credentials changed", async () => {
    const dir = scratch();
    const secretsPath = join(dir, "secrets.json");
    const accountsPath = join(dir, "accounts.json");
    SecretStore.open(secretsPath, KEY).set("probe", "password", "prim");
    SecretStore.open(secretsPath, KEY).set("probe", "password", "wk", "work");

    const opened: string[] = [];
    const base = probe();
    const adapter = {
      ...base,
      async createSession(context: Parameters<typeof base.createSession>[0]) {
        opened.push(context.credentials["password"] as string);
        return base.createSession(context);
      },
    } as Adapter<AdapterSession>;
    const client = await connect(adapter, { env: {}, secretsPath, secretKey: KEY, accountsPath });
    expect(opened.sort()).toEqual(["prim", "wk"]);

    // Naming the primary account re-labels it; nobody logs in again.
    writeFileSync(accountsPath, JSON.stringify({ probe: { primary: "personal" } }));
    await until(async () => body(await call(client, "probe_whoami", { account: "personal" }))["password"] === "prim");
    // A third account appears: only it connects.
    SecretStore.open(secretsPath, KEY).set("probe", "password", "mar", "maria");
    await until(async () => body(await call(client, "probe_whoami", { account: "maria" }))["password"] === "mar");
    expect(opened.sort()).toEqual(["mar", "prim", "wk"]);

    // One account's password changes: that one reconnects, the others do not.
    SecretStore.open(secretsPath, KEY).set("probe", "password", "wk2", "work");
    await until(async () => body(await call(client, "probe_whoami", { account: "work" }))["password"] === "wk2");
    expect(opened.sort()).toEqual(["mar", "prim", "wk", "wk2"]);
  }, 40_000);

  it("tries a rotated credential again on the next tick when the first reload failed", async () => {
    const dir = scratch();
    const secretsPath = join(dir, "secrets.json");
    const accountsPath = join(dir, "accounts.json");
    SecretStore.open(secretsPath, KEY).set("probe", "password", "prim");
    SecretStore.open(secretsPath, KEY).set("probe", "password", "wk", "work");

    const base = probe();
    let refused = 0;
    const adapter = {
      ...base,
      async createSession(context: Parameters<typeof base.createSession>[0]) {
        // The rotated password is refused once, as a transient upstream failure.
        if (context.credentials["password"] === "wk2" && refused === 0) {
          refused += 1;
          throw new Error("upstream had a bad moment");
        }
        return base.createSession(context);
      },
    } as Adapter<AdapterSession>;
    const client = await connect(adapter, { env: {}, secretsPath, secretKey: KEY, accountsPath });

    SecretStore.open(secretsPath, KEY).set("probe", "password", "wk2", "work");
    // Nothing else is touched afterwards: the retry has to come from the watcher alone.
    await until(async () => body(await call(client, "probe_whoami", { account: "work" }))["password"] === "wk2");
    expect(refused).toBe(1);
  }, 40_000);

  it("does not retry a refused password until the account's credentials change", async () => {
    const dir = scratch();
    const secretsPath = join(dir, "secrets.json");
    const accountsPath = join(dir, "accounts.json");
    SecretStore.open(secretsPath, KEY).set("probe", "password", "prim");
    SecretStore.open(secretsPath, KEY).set("probe", "password", "wk", "work");

    const base = probe();
    const attempts: string[] = [];
    const adapter = {
      ...base,
      async createSession(context: Parameters<typeof base.createSession>[0]) {
        const password = context.credentials["password"] as string;
        attempts.push(password);
        if (password === "bad") throw new PontixError("auth_failed", "wrong password");
        return base.createSession(context);
      },
    } as Adapter<AdapterSession>;
    const client = await connect(adapter, { env: {}, secretsPath, secretKey: KEY, accountsPath });

    SecretStore.open(secretsPath, KEY).set("probe", "password", "bad", "work");
    type Rows = { modules: Array<{ accounts: Array<{ name: string; problem?: string }> }> };
    await until(async () => {
      const status = body(await call(client, "pontix_status")) as Rows;
      return status.modules[0]?.accounts.find((row) => row.name === "work")?.problem !== undefined;
    });
    expect(attempts.filter((password) => password === "bad")).toHaveLength(1);

    // Longer than the first retry gap (4s) and an unrelated file change: still one try.
    SecretStore.open(secretsPath, KEY).set("probe", "password", "mar", "maria");
    await until(async () => body(await call(client, "probe_whoami", { account: "maria" }))["password"] === "mar");
    await new Promise((done) => setTimeout(done, 6_000));
    expect(attempts.filter((password) => password === "bad")).toHaveLength(1);
    const status = body(await call(client, "pontix_status")) as Rows;
    expect(status.modules[0]?.accounts.find((row) => row.name === "work")?.problem).toMatch(/not retried/);
    // The working session was kept.
    expect(body(await call(client, "probe_whoami", { account: "work" }))["password"]).toBe("wk");

    // A changed password is tried at once.
    SecretStore.open(secretsPath, KEY).set("probe", "password", "good", "work");
    await until(async () => body(await call(client, "probe_whoami", { account: "work" }))["password"] === "good");
  }, 60_000);
});

describe("which failed logins are worth retrying", () => {
  it("retries what can pass by itself and not what is refused", () => {
    expect(isTransient(new Error("socket hang up"))).toBe(true);
    expect(isTransient(new PontixError("upstream_unavailable", "down", { upstreamStatus: 503 }))).toBe(true);
    expect(isTransient(new PontixError("upstream_unavailable", "down"))).toBe(true);
    expect(isTransient(new PontixError("upstream_unavailable", "timeout", { upstreamStatus: 408 }))).toBe(true);
    expect(isTransient(new PontixError("rate_limited", "slow down"))).toBe(true);
    expect(isTransient(new PontixError("auth_failed", "wrong password"))).toBe(false);
    expect(isTransient(new PontixError("auth_required", "missing"))).toBe(false);
    expect(isTransient(new PontixError("upstream_unavailable", "forbidden", { upstreamStatus: 403 }))).toBe(false);
    expect(isTransient(new PontixError("upstream_changed", "shape"))).toBe(false);
  });
});
