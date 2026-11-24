import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { plantInstalledFixture, type InstalledFixture } from "./testing/installed-fixtures.js";

/**
 * Two real `pontix serve` processes over a connector that allows one live
 * session per account: exactly one holds it, the other says who, and takes over
 * when the first goes. Needs `pnpm -r build`, like the other end-to-end tests.
 */
const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "../dist/index.js");

let dir: string;
let fixture: InstalledFixture;
const clients: Client[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-exclusive-e2e-"));
  fixture = plantInstalledFixture(
    "exclusive",
    `export default {
  id: "exclusive-probe",
  displayName: "Exclusive probe",
  homepage: "https://example.test",
  sourceKind: "private_api",
  category: "other",
  exclusiveSession: true,
  credentials: { fields: [{ name: "password", env: "PONTIX_EXCLUSIVE_PROBE_PASSWORD", description: "", secret: true, required: true }] },
  tools: [],
  createSession: async () => ({ healthcheck: async () => {}, close: async () => {} }),
};
`,
  );
});
afterEach(async () => {
  await Promise.allSettled(clients.splice(0).map((client) => client.close()));
  fixture.remove();
  rmSync(dir, { recursive: true, force: true });
});

async function serve(): Promise<{ client: Client; pid: number | null }> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, "serve", fixture.id, "--secrets-file", join(dir, "absent.json"), "--status-file", join(dir, "status.json")],
    env: {
      PATH: process.env["PATH"] ?? "",
      PONTIX_EXCLUSIVE_PROBE_PASSWORD: "p",
      PONTIX_LOCKS_DIR: join(dir, "locks"),
    },
    stderr: "ignore",
  });
  const client = new Client({ name: "e2e", version: "0.0.0" });
  await client.connect(transport);
  clients.push(client);
  return { client, pid: transport.pid };
}

async function stateOf(client: Client): Promise<{ state: string; problem?: string }> {
  const result = await client.callTool({ name: "pontix_status", arguments: {} });
  const text = (result.content as Array<{ text: string }>)[0]?.text ?? "{}";
  const parsed = JSON.parse(text) as { modules: Array<{ id: string; state: string; problem?: string }> };
  const row = parsed.modules.find((module) => module.id === "exclusive-probe");
  if (row === undefined) throw new Error(`no status row in ${text}`);
  return row;
}

describe("two pontix serve processes over an exclusive connector", () => {
  it("lets one hold the session, names it to the other, and hands over when it exits", async () => {
    const first = await serve();
    expect((await stateOf(first.client)).state).toBe("ready");

    const second = await serve();
    const waiting = await stateOf(second.client);
    expect(waiting.state).toBe("unavailable");
    expect(waiting.problem).toContain(`in use by another Pontix process (pid ${first.pid})`);

    // The first client going away is how a stdio server ends.
    await first.client.close();
    let state = waiting.state;
    for (let i = 0; i < 40 && state !== "ready"; i += 1) {
      await new Promise((tick) => setTimeout(tick, 250));
      state = (await stateOf(second.client)).state;
    }
    expect(state).toBe("ready");
  }, 30_000);
});
