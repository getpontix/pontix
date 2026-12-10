import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretStore, defineAdapter, defineTool, type Adapter, type AdapterSession } from "@pontix/core";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { buildServer } from "./server.js";

/**
 * Adding and removing a module while the server runs: a connector installed
 * into the module layer after start, seen the way a client sees it.
 */

interface Made {
  readonly adapter: Adapter<AdapterSession>;
  readonly opened: () => number;
  readonly closed: () => number;
}

function make(id: string, options: { needsToken?: boolean } = {}): Made {
  let opened = 0;
  let closed = 0;
  const tool = defineTool<AdapterSession, z.ZodObject<Record<string, never>>>({
    name: "ping",
    description: `Ping ${id}.`,
    input: z.object({}),
    readOnly: true,
    async execute() {
      return { from: id };
    },
  });
  const adapter = defineAdapter<AdapterSession>({
    id,
    displayName: id,
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: {
      fields:
        options.needsToken === true
          ? [{ name: "token", env: `PONTIX_${id.toUpperCase()}_TOKEN`, description: "Token", secret: true, required: true }]
          : [],
    },
    tools: [tool],
    async createSession(): Promise<AdapterSession> {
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

async function serve(first: Made, env: Record<string, string> = {}) {
  const built = await buildServer([first.adapter], { env });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([built.server.connect(serverTransport), client.connect(clientTransport)]);
  teardown.push(async () => {
    await client.close();
    await built.close();
  });
  const names = async () => (await client.listTools()).tools.map((tool) => tool.name).sort();
  return { built, client, names };
}

describe("starting with no module", () => {
  it("is refused unless the host says modules will arrive", async () => {
    await expect(buildServer([], {})).rejects.toThrow("No modules to serve");
  });

  it("serves only pontix_status, then a module added later once it is enabled", async () => {
    const built = await buildServer([], { allowEmpty: true });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await Promise.all([built.server.connect(serverTransport), client.connect(clientTransport)]);
    teardown.push(async () => {
      await client.close();
      await built.close();
    });
    const names = async () => (await client.listTools()).tools.map((tool) => tool.name).sort();
    expect(await names()).toEqual(["pontix_status"]);

    await built.addModule(make("alpha").adapter);
    await built.setEnabled(["alpha"]);

    expect(await names()).toEqual(["alpha_ping", "pontix_status"]);
  });
});

describe("adding a module while the server runs", () => {
  it("loads it switched off: no tools and no session until it is enabled", async () => {
    const first = make("alpha");
    const second = make("beta");
    const served = await serve(first);

    await served.built.addModule(second.adapter);

    expect(await served.names()).toEqual(["alpha_ping", "pontix_status"]);
    expect(second.opened()).toBe(0);
  });

  it("serves it, live, once it is enabled, and tells the connected client", async () => {
    const first = make("alpha");
    const second = make("beta");
    const served = await serve(first);
    await served.built.addModule(second.adapter);

    await served.built.setEnabled(["alpha", "beta"]);

    expect(await served.names()).toEqual(["alpha_ping", "beta_ping", "pontix_status"]);
    expect((await served.client.callTool({ name: "beta_ping", arguments: {} })).isError).toBeFalsy();
    expect(first.opened()).toBe(1);
    expect(second.opened()).toBe(1);
  });

  it("reads the credentials it needs from the environment", async () => {
    const second = make("beta", { needsToken: true });
    const served = await serve(make("alpha"), { PONTIX_BETA_TOKEN: "secret" });
    await served.built.addModule(second.adapter);

    await served.built.setEnabled(["alpha", "beta"]);

    expect(await served.names()).toContain("beta_ping");
  });

  it("is reported as unavailable, not fatal, when its credentials are missing", async () => {
    const second = make("beta", { needsToken: true });
    const served = await serve(make("alpha"));
    await served.built.addModule(second.adapter);

    await served.built.setEnabled(["alpha", "beta"]);

    expect(await served.names()).toEqual(["alpha_ping", "pontix_status"]);
  });

  it("does nothing for an id that is already loaded, so a repeat cannot replace the running one", async () => {
    const first = make("alpha");
    const served = await serve(first);

    await served.built.addModule(make("alpha").adapter);

    expect(await served.names()).toEqual(["alpha_ping", "pontix_status"]);
    expect(first.closed()).toBe(0);
  });

  it("can be added after the server was closed without a trace", async () => {
    const served = await serve(make("alpha"));
    await served.built.close();
    await expect(served.built.addModule(make("beta").adapter)).resolves.toBeUndefined();
  });
});

describe("removing a module while the server runs", () => {
  it("takes its tools away from the connected client and retires its session", async () => {
    const first = make("alpha");
    const second = make("beta");
    const served = await serve(first);
    await served.built.addModule(second.adapter);
    await served.built.setEnabled(["alpha", "beta"]);
    expect(await served.names()).toContain("beta_ping");

    await served.built.removeModule("beta");

    expect(await served.names()).toEqual(["alpha_ping", "pontix_status"]);
    expect(second.closed()).toBe(1);
    expect(first.closed()).toBe(0);
  });

  it("forgets it: a later enable of that id starts nothing, and it can be added again", async () => {
    const served = await serve(make("alpha"));
    const second = make("beta");
    await served.built.addModule(second.adapter);
    await served.built.removeModule("beta");

    await served.built.setEnabled(["alpha", "beta"]);
    expect(second.opened()).toBe(0);

    const again = make("beta");
    await served.built.addModule(again.adapter);
    await served.built.setEnabled(["alpha", "beta"]);
    expect(again.opened()).toBe(1);
  });

  it("serves it again when added back after removal, with credentials that only the environment had", async () => {
    const env: Record<string, string> = { PONTIX_BETA_TOKEN: "secret" };
    const served = await serve(make("alpha"), env);
    await served.built.addModule(make("beta", { needsToken: true }).adapter);
    await served.built.setEnabled(["alpha", "beta"]);
    expect(await served.names()).toContain("beta_ping");
    // Scrubbed from the environment once the module took them.
    expect(env["PONTIX_BETA_TOKEN"]).toBeUndefined();

    await served.built.removeModule("beta");
    const again = make("beta", { needsToken: true });
    await served.built.addModule(again.adapter);
    await served.built.setEnabled(["alpha", "beta"]);

    expect(await served.names()).toContain("beta_ping");
    expect(again.opened()).toBe(1);
    expect(env["PONTIX_BETA_TOKEN"]).toBeUndefined();
  });

  it("resolves a re-added module's credentials afresh: a store value saved after the uninstall wins over what was remembered", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pontix-readd-"));
    const secretsPath = join(dir, "secrets.json");
    const key = "0123456789abcdef0123456789abcdef";
    const whoami = defineTool<AdapterSession & { password: string }, z.ZodObject<Record<string, never>>>({
      name: "whoami",
      description: "Reports the credential this session holds.",
      input: z.object({}),
      readOnly: true,
      async execute(session) {
        return { password: session.password };
      },
    });
    const probe = (): Adapter<AdapterSession> =>
      defineAdapter<AdapterSession & { password: string }>({
        id: "probe",
        displayName: "Probe",
        homepage: "https://example.test",
        sourceKind: "private_api",
        category: "other",
        credentials: { fields: [{ name: "password", env: "PONTIX_PROBE_PASSWORD", description: "", secret: true, required: true }] },
        tools: [whoami],
        async createSession(context) {
          return { password: context.credentials["password"] as string, async healthcheck() {}, async close() {} };
        },
      }) as unknown as Adapter<AdapterSession>;

    try {
      const built = await buildServer([make("alpha").adapter], { env: { PONTIX_PROBE_PASSWORD: "from-env" }, secretsPath, secretKey: key });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "test-client", version: "0.0.0" });
      await Promise.all([built.server.connect(serverTransport), client.connect(clientTransport)]);
      teardown.push(async () => {
        await client.close();
        await built.close();
      });
      const password = async (): Promise<string> => {
        const result = await client.callTool({ name: "probe_whoami", arguments: {} });
        return (JSON.parse(((result.content as { text: string }[])[0] as { text: string }).text) as { password: string }).password;
      };

      await built.addModule(probe());
      await built.setEnabled(["alpha", "probe"]);
      expect(await password()).toBe("from-env");

      await built.removeModule("probe");
      SecretStore.open(secretsPath, key).set("probe", "password", "saved-later");
      await built.addModule(probe());
      await built.setEnabled(["alpha", "probe"]);

      expect(await password()).toBe("saved-later");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does nothing for an id that is not loaded", async () => {
    const served = await serve(make("alpha"));
    await expect(served.built.removeModule("nope")).resolves.toBeUndefined();
    expect(await served.names()).toEqual(["alpha_ping", "pontix_status"]);
  });
});
