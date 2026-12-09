import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { defineAdapter, defineTool, type Adapter, type AdapterSession, type FileStore } from "@pontix/core";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createFileStoreHost } from "./files.js";
import { buildServer } from "./server.js";

/**
 * `ServeOptions.files` to an adapter's `context.files`, through the real
 * server: which area each account of a module saves into.
 */
interface FilesSession extends AdapterSession {
  readonly files: FileStore;
}

const empty = z.object({});

function saver(): Adapter<AdapterSession> {
  const save = defineTool<FilesSession, typeof empty>({
    name: "save",
    description: "Stores a file.",
    input: empty,
    readOnly: true,
    async execute(session) {
      const stored = await session.files.save({ name: "a.txt", mimeType: "text/plain", bytes: new Uint8Array([1, 2, 3]) });
      return { ref: stored.ref, url: stored.url };
    },
  });
  return defineAdapter<FilesSession>({
    id: "probe",
    displayName: "Probe",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: {
      fields: [{ name: "password", env: "PONTIX_PROBE_PASSWORD", description: "", secret: true, required: true }],
    },
    tools: [save] as never,
    async createSession(context) {
      return { files: context.files, async healthcheck() {}, async close() {} };
    },
  }) as unknown as Adapter<AdapterSession>;
}

let dir: string;
const teardown: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(teardown.splice(0).map((done) => done()));
  rmSync(dir, { recursive: true, force: true });
});

async function connect(env: NodeJS.ProcessEnv): Promise<Client> {
  dir = mkdtempSync(join(tmpdir(), "pontix-files-wiring-"));
  const files = createFileStoreHost({ env: { PONTIX_FILES_DIR: dir }, home: "/nonexistent-home" });
  const { server, close } = await buildServer([saver()], { env, files });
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
async function save(client: Client, args: Record<string, unknown> = {}): Promise<{ ref: string; url: string }> {
  const result = (await client.callTool({ name: "probe_save", arguments: args })) as Result;
  expect(result.isError).not.toBe(true);
  return JSON.parse(result.content[0]?.text ?? "{}");
}

describe("ServeOptions.files reaching an adapter", () => {
  it("saves the primary account into <module> and a named account into <module>@<account>", async () => {
    const client = await connect({ PONTIX_PROBE_PASSWORD: "prim", PONTIX_PROBE_PASSWORD__WORK: "wk" });

    const primary = await save(client);
    const work = await save(client, { account: "work" });

    expect(existsSync(join(dir, "probe", primary.ref, "blob"))).toBe(true);
    expect(primary.url).toMatch(/\/files\/probe\//);
    expect(existsSync(join(dir, "probe@work", work.ref, "blob"))).toBe(true);
    expect(work.url).toMatch(/\/files\/probe@work\//);
    expect(existsSync(join(dir, "probe", work.ref))).toBe(false);
  });
});
