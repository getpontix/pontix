import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleFilesApi, parseFilesRoute, uploadsInFlight } from "./files-api.js";
import type { PanelFiles } from "./files-route.js";

// A write that fails after bytes were counted: the real `open`, with a handle
// whose `write` can be told to fail.
const failing = vi.hoisted(() => ({ write: false }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      const write = handle.write.bind(handle);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (handle as any).write = (...writeArgs: unknown[]) =>
        failing.write ? Promise.reject(new Error("ENOSPC: no space left on /secret/disk")) : (write as (...a: unknown[]) => unknown)(...writeArgs);
      return handle;
    },
  };
});

/**
 * The files API with its own small server, so what is injected (the installed
 * connectors, a store that fails) is under the test's control.
 */
let dir: string;
let servers: Server[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-files-robust-"));
  failing.write = false;
});
afterEach(async () => {
  await Promise.all(
    servers.map((server) => {
      server.closeAllConnections();
      return new Promise((done) => server.close(done));
    }),
  );
  servers = [];
  rmSync(dir, { recursive: true, force: true });
});

function config(over: Partial<PanelFiles> = {}, where = dir): PanelFiles {
  return { dir: where, ttlMs: 86_400_000, maxBytes: 1000, maxTotalBytes: 1000, ...over };
}

async function serve(files: PanelFiles, uploadAreas: () => Promise<ReadonlySet<string>> = async () => new Set(["telegram", "gcal"])): Promise<string> {
  const server = createServer((request, response) => {
    const route = parseFilesRoute(request.method, new URL(request.url ?? "/", "http://x").pathname);
    if (route === undefined) {
      response.writeHead(404).end();
      return;
    }
    void handleFilesApi(route, { request, response, files, csrfPassed: true, uploadAreas });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function streamOf(chunks: number, size: number, delayMs = 0): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (delayMs > 0) await new Promise((done) => setTimeout(done, delayMs));
      if (sent === chunks) controller.close();
      else {
        sent += 1;
        controller.enqueue(new Uint8Array(size));
      }
    },
  });
}

const post = (base: string, area: string, body: Uint8Array | ReadableStream<Uint8Array>, signal?: AbortSignal) =>
  fetch(`${base}/api/files/${area}/uploads`, { method: "POST", body, duplex: "half", ...(signal === undefined ? {} : { signal }) } as RequestInit);

describe("a refusal while the client is still sending", () => {
  it("reaches the client as the status, not as a reset connection", async () => {
    const base = await serve(config({ maxBytes: 100 }));
    // About 2.5 MiB, chunked and slowly, against a 100-byte cap: the server
    // refuses at the first chunk and the client is still sending for a while.
    const response = await post(base, "telegram", streamOf(40, 64 * 1024, 2));
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "file_too_large" });
    expect(readdirSync(join(dir, "telegram", "uploads"))).toEqual([]);
  });

  it("does the same for a full store", async () => {
    const base = await serve(config({ maxBytes: 10_000_000, maxTotalBytes: 500 }));
    const response = await post(base, "telegram", streamOf(40, 64 * 1024, 2));
    expect(response.status).toBe(507);
    expect(await response.json()).toEqual({ error: "store_full" });
  });
});

describe("the bytes charged to uploads in flight are released", () => {
  /** An upload that only fits when nothing is still charged: the cap is 1000 and it is 900 bytes. */
  async function nearTheCapSucceeds(base: string): Promise<void> {
    const response = await post(base, "gcal", new Uint8Array(900));
    expect(response.status).toBe(201);
  }

  it("after a refused over-cap file", async () => {
    const files = config({ maxBytes: 950 });
    const base = await serve(files);
    expect((await post(base, "telegram", streamOf(3, 500))).status).toBe(413);
    await vi.waitFor(() => expect(uploadsInFlight(files)).toBe(0));
    await nearTheCapSucceeds(base);
  });

  it("after a refused full store", async () => {
    const files = config({ maxBytes: 5000, maxTotalBytes: 1000 });
    const base = await serve(files);
    expect((await post(base, "telegram", streamOf(3, 500))).status).toBe(507);
    await vi.waitFor(() => expect(uploadsInFlight(files)).toBe(0));
    rmSync(join(dir, "telegram"), { recursive: true, force: true });
    await nearTheCapSucceeds(base);
  });

  it("after the client went away mid-upload", async () => {
    const files = config();
    const base = await serve(files);
    const controller = new AbortController();
    let sent = false;
    const stalled = new ReadableStream<Uint8Array>({
      pull(controller2) {
        if (sent) return new Promise(() => undefined); // never finishes
        sent = true;
        controller2.enqueue(new Uint8Array(400));
      },
    });
    const pending = post(base, "telegram", stalled, controller.signal).catch(() => undefined);
    await vi.waitFor(() => expect(uploadsInFlight(files)).toBeGreaterThan(0));
    controller.abort();
    await pending;
    await vi.waitFor(() => expect(uploadsInFlight(files)).toBe(0));
    // Nothing of the abandoned upload is left to count.
    await vi.waitFor(() => expect(readdirSync(join(dir, "telegram", "uploads"))).toEqual([]));
    await nearTheCapSucceeds(base);
  });

  it("after a write failed, and the failure's detail is not leaked", async () => {
    const files = config();
    const base = await serve(files);
    failing.write = true;
    const response = await post(base, "telegram", new Uint8Array(400));
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: "upload_failed" });
    expect(text).not.toContain("secret");
    failing.write = false;
    expect(uploadsInFlight(files)).toBe(0);
    expect(readdirSync(join(dir, "telegram", "uploads"))).toEqual([]);
    await nearTheCapSucceeds(base);
  });
});

describe("two panels over different folders", () => {
  it("do not charge each other for uploads in flight", async () => {
    const otherDir = mkdtempSync(join(tmpdir(), "pontix-files-robust-other-"));
    try {
      const a = config({}, dir);
      const b = config({}, otherDir);
      const baseA = await serve(a);
      const baseB = await serve(b);
      let sent = false;
      const stalled = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent) return new Promise(() => undefined);
          sent = true;
          controller.enqueue(new Uint8Array(900));
        },
      });
      const controller = new AbortController();
      const running = post(baseA, "telegram", stalled, controller.signal).catch(() => undefined);
      await vi.waitFor(() => expect(uploadsInFlight(a)).toBe(900));
      expect(uploadsInFlight(b)).toBe(0);
      // B's whole 1000 bytes are still free while A holds 900 in flight.
      expect((await post(baseB, "telegram", new Uint8Array(900))).status).toBe(201);
      controller.abort();
      await running;
      await vi.waitFor(() => expect(uploadsInFlight(a)).toBe(0));
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it("do charge uploads that share one panel's settings", async () => {
    const files = config();
    const base = await serve(files);
    let sent = false;
    const stalled = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) return new Promise(() => undefined);
        sent = true;
        controller.enqueue(new Uint8Array(900));
      },
    });
    const controller = new AbortController();
    const running = post(base, "telegram", stalled, controller.signal).catch(() => undefined);
    await vi.waitFor(() => expect(uploadsInFlight(files)).toBe(900));
    expect((await post(base, "gcal", new Uint8Array(900))).status).toBe(507);
    controller.abort();
    await running;
  });
});

describe("a failure is a status, with nothing internal in it", () => {
  /** Settings whose directory cannot be read: every disk access of the API throws, naming a path. */
  const broken = (): PanelFiles =>
    ({
      ...config(),
      get dir(): string {
        throw new Error("EACCES: /secret/path/files");
      },
    }) as PanelFiles;

  async function bodyOf(response: Response): Promise<{ status: number; text: string }> {
    return { status: response.status, text: await response.text() };
  }

  it("answers 500 when the listing cannot be read", async () => {
    const base = await serve(broken());
    const { status, text } = await bodyOf(await fetch(`${base}/api/files`));
    expect(status).toBe(500);
    expect(JSON.parse(text)).toEqual({ error: "files_unreadable" });
    expect(text).not.toContain("secret");
  });

  it("answers 500 when a delete fails", async () => {
    const base = await serve(broken());
    const { status, text } = await bodyOf(await fetch(`${base}/api/files/telegram/${"a".repeat(32)}`, { method: "DELETE" }));
    expect(status).toBe(500);
    expect(JSON.parse(text)).toEqual({ error: "delete_failed" });
    expect(text).not.toContain("secret");
  });

  it("answers 502 when the installed connectors cannot be looked up, and creates nothing", async () => {
    const base = await serve(
      config(),
      async () => {
        throw new Error("spawn /usr/local/bin/pontix ENOENT");
      },
    );
    const { status, text } = await bodyOf(await post(base, "telegram", new Uint8Array(5)));
    expect(status).toBe(502);
    expect(JSON.parse(text)).toEqual({ error: "connectors_unavailable" });
    expect(text).not.toContain("pontix");
    expect(existsSync(join(dir, "telegram"))).toBe(false);
  });

  it("answers 500 when an upload fails before it starts to write", async () => {
    const base = await serve(broken());
    const { status, text } = await bodyOf(await post(base, "telegram", new Uint8Array(5)));
    expect(status).toBe(500);
    expect(JSON.parse(text)).toEqual({ error: "upload_failed" });
    expect(text).not.toContain("secret");
  });
});
