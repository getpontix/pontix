import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { defineAdapter, defineTool, type Adapter, type AdapterContext, type AdapterSession } from "@pontix/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ServeOptions } from "./options.js";
import { buildServer } from "./server.js";

/**
 * Swapping a module's code while the server runs, seen the way a client sees
 * it: the tool list, `tools/list_changed` and `pontix_status`.
 */

interface Version {
  readonly adapter: Adapter<AdapterSession>;
  readonly opened: () => number;
  readonly closed: () => number;
}

/** One module id, two "releases" told apart by their tools. */
function version(tool: string, options: { kinds?: string[]; gate?: Promise<void>; failOpen?: boolean; extraField?: boolean } = {}): Version {
  let opened = 0;
  let closed = 0;
  const only = defineTool<AdapterSession, z.ZodObject<Record<string, never>>>({
    name: tool,
    description: `The ${tool} tool.`,
    input: z.object({}),
    readOnly: true,
    ...(options.kinds === undefined ? {} : { thirdPartyData: options.kinds }),
    async execute() {
      return { from: tool };
    },
  });
  const adapter = defineAdapter<AdapterSession>({
    id: "alpha",
    displayName: "Alpha",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: {
      fields: [
        { name: "token", env: "PONTIX_ALPHA_TOKEN", description: "Token", secret: true, required: true },
        ...(options.extraField === true
          ? [{ name: "extra", env: "PONTIX_ALPHA_EXTRA", description: "Extra", secret: true, required: true }]
          : []),
      ],
    },
    tools: [only],
    async createSession(_context: AdapterContext): Promise<AdapterSession> {
      opened += 1;
      if (options.gate !== undefined) await options.gate;
      if (options.failOpen === true) throw new Error("login refused");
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

async function serve(first: Version, options: ServeOptions = {}) {
  const built = await buildServer([first.adapter], { env: { PONTIX_ALPHA_TOKEN: "t" }, ...options });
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
    const [text] = result.content as Array<{ text: string }>;
    return (JSON.parse(text?.text ?? "{}") as { modules: Array<{ id: string; tools: string[] }> }).modules;
  };
  return { built, client, names, status, changes: () => changes };
}

describe("replacing a module while the server runs", () => {
  it("serves the new adapter's tools, tells the client, and retires the old session", async () => {
    const v1 = version("old");
    const v2 = version("fresh");
    const served = await serve(v1);
    expect(await served.names()).toEqual(["alpha_old", "pontix_status"]);

    await served.built.replaceModule("alpha", v2.adapter);

    expect(served.changes()).toBeGreaterThan(0);
    expect(await served.names()).toEqual(["alpha_fresh", "pontix_status"]);
    const called = await served.client.callTool({ name: "alpha_fresh", arguments: {} });
    expect(called.isError).toBeFalsy();
    expect(v1.closed()).toBe(1);
    expect(v2.opened()).toBe(1);
    expect((await served.status())[0]?.tools).toEqual(["alpha_fresh"]);
  });

  it("swaps a switched-off module without starting it, so the next switch-on uses the new adapter", async () => {
    const v1 = version("old");
    const v2 = version("fresh");
    const served = await serve(v1, { enabled: [] });

    await served.built.replaceModule("alpha", v2.adapter);
    expect(v1.opened()).toBe(0);
    expect(v2.opened()).toBe(0);
    expect(await served.names()).toEqual(["pontix_status"]);

    await served.built.setEnabled(["alpha"]);

    expect(await served.names()).toEqual(["alpha_fresh", "pontix_status"]);
    expect(v1.opened()).toBe(0);
    expect(v2.opened()).toBe(1);
  });

  it("keeps the old version running, untouched, when the new one cannot be resolved", async () => {
    const v1 = version("old");
    const v2 = version("fresh", { extraField: true });
    const served = await serve(v1);

    await expect(served.built.replaceModule("alpha", v2.adapter)).rejects.toThrow(/running version is untouched/);

    expect(v1.closed()).toBe(0);
    expect(v2.opened()).toBe(0);
    expect(await served.names()).toEqual(["alpha_old", "pontix_status"]);
    expect((await served.client.callTool({ name: "alpha_old", arguments: {} })).isError).toBeFalsy();
  });

  it("puts the previous version back when the new one does not start, and says so", async () => {
    const v1 = version("old");
    const v2 = version("fresh", { failOpen: true });
    const served = await serve(v1);

    await expect(served.built.replaceModule("alpha", v2.adapter)).rejects.toThrow(/previous version was restored/);

    expect(v2.closed()).toBe(0);
    expect(v1.opened()).toBe(2);
    expect(v1.closed()).toBe(1);
    expect(await served.names()).toEqual(["alpha_old", "pontix_status"]);
    expect((await served.status())[0]?.tools).toEqual(["alpha_old"]);
    expect((await served.client.callTool({ name: "alpha_old", arguments: {} })).isError).toBeFalsy();
  });

  it("starts the retries over for the new adapter", async () => {
    vi.useFakeTimers();
    try {
      const v1 = version("old", { failOpen: true });
      const v2 = version("fresh", { failOpen: true });
      const served = await serve(v1, { enabled: [] });
      await served.built.setEnabled(["alpha"]);
      // Two retries of the old adapter are spent: the next would wait 16 s.
      await vi.advanceTimersByTimeAsync(4_000 + 8_000 + 100);
      expect(v1.opened()).toBe(3);

      // The old one was not serving, so the new one stays whatever happens.
      await served.built.replaceModule("alpha", v2.adapter);
      expect(v2.opened()).toBe(1);

      // The first gap again (4 s), not the 16 s the old adapter had reached.
      await vi.advanceTimersByTimeAsync(4_000 + 100);
      expect(v2.opened()).toBe(2);
      expect(v1.opened()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses an adapter with another id, and an id that was never loaded, changing nothing", async () => {
    const served = await serve(version("old"));
    const stranger = defineAdapter<AdapterSession>({
      ...version("x").adapter,
      id: "beta",
    });

    await expect(served.built.replaceModule("alpha", stranger)).rejects.toThrow(/whose id is "beta"/);
    await expect(served.built.replaceModule("beta", stranger)).rejects.toThrow(/not loaded/);

    expect(await served.names()).toEqual(["alpha_old", "pontix_status"]);
  });

  it("stays consistent when it races with switching the module off and on", async () => {
    const v1 = version("old");
    const v2 = version("fresh");
    const served = await serve(v1);

    // Issued back to back, without awaiting: the queue orders them.
    const jobs = [
      served.built.setEnabled([]),
      served.built.replaceModule("alpha", v2.adapter),
      served.built.setEnabled(["alpha"]),
    ];
    await Promise.all(jobs);

    expect(await served.names()).toEqual(["alpha_fresh", "pontix_status"]);
    expect(v1.opened()).toBe(1);
    expect(v1.closed()).toBe(1);
    expect(v2.opened()).toBe(1);
    expect(v2.closed()).toBe(0);
  });

  it("is not overtaken by a switch-off issued while the replacement is still logging in", async () => {
    let release: () => void = () => undefined;
    const v1 = version("old");
    const v2 = version("fresh", { gate: new Promise<void>((resolve) => (release = resolve)) });
    const served = await serve(v1);

    const replacing = served.built.replaceModule("alpha", v2.adapter);
    const disabling = served.built.setEnabled([]);
    await vi.waitFor(() => expect(v2.opened()).toBe(1));
    release();
    await Promise.all([replacing, disabling]);

    expect(await served.names()).toEqual(["pontix_status"]);
    expect(v2.closed()).toBe(1);
    expect(v1.closed()).toBe(1);
  });

  it("applies the consent again: kinds that changed are not served until they are allowed", async () => {
    const old = ["names"];
    const widened = ["names", "email addresses"];
    const served = await serve(version("roster", { kinds: old }), {
      thirdPartyConsent: { alpha: { roster: old } },
    });
    expect(await served.names()).toContain("alpha_roster");

    await served.built.replaceModule("alpha", version("roster", { kinds: widened }).adapter);

    expect(await served.names()).toEqual(["pontix_status"]);
    expect((await served.status())[0]?.tools).toEqual([]);

    await served.built.setThirdPartyConsent({ alpha: { roster: widened } });
    expect(await served.names()).toEqual(["alpha_roster", "pontix_status"]);
  });
});
