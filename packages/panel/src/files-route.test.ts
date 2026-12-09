import { createReadStream, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, type ReadStream } from "node:fs";
import { createServer, get as httpGet } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FILE_AREA_PATTERN, FILE_REF_PATTERN } from "@pontix/core";
import { contentDisposition, isNavigation, parseFilePath, serveStoredFile } from "./files-route.js";
import { createPanel } from "./server.js";
import { AREA, REF, filenameFromDisposition, parseDownloadHash, downloadStored } from "./web/download.js";

const PASSPHRASE = "a-long-enough-passphrase";
const DAY = 24 * 60 * 60 * 1000;
const REF_A = "0123456789abcdef0123456789abcdef";
const BYTES = Uint8Array.from([1, 2, 3, 250, 0, 65]);

let dir: string;
let filesDir: string;
let stop: () => Promise<void>;

const config = () => ({ dir: filesDir, ttlMs: 7 * DAY, maxBytes: 50 * 1024 * 1024, maxTotalBytes: 1024 * 1024 * 1024 });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-files-route-"));
  filesDir = join(dir, "files");
  mkdirSync(filesDir);
});
afterEach(async () => {
  await stop?.();
  rmSync(dir, { recursive: true, force: true });
});

function put(area: string, ref: string, name = "Holiday photo.jpg", createdAt = Date.now()): string {
  const folder = join(filesDir, area, ref);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "blob"), BYTES);
  writeFileSync(join(folder, "meta.json"), JSON.stringify({ name, mimeType: "image/jpeg", size: BYTES.length, createdAt }));
  return folder;
}

async function start() {
  const { server, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: join(dir, "panel.json"),
    catalogPath: join(dir, "catalog.json"),
    sources: { cli: "true", envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
    files: config(),
    updates: null,
    iconFetcher: null,
    port: 0,
  });
  const address = await listen();
  const base = `http://127.0.0.1:${address.port}`;
  stop = () => new Promise<void>((done) => server.close(() => done()));
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASSPHRASE }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { base, cookie };
}

describe("GET /files/<area>/<ref>", () => {
  it("streams the bytes as a forced download with the locked-down headers", async () => {
    put("telegram", REF_A);
    const { base, cookie } = await start();

    const response = await fetch(`${base}/files/telegram/${REF_A}`, { headers: { cookie } });

    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("content-disposition")).toBe(
      `attachment; filename="Holiday photo.jpg"; filename*=UTF-8''Holiday%20photo.jpg`,
    );
    expect(response.headers.get("content-length")).toBe(String(BYTES.length));
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  });

  it("sends the blob's real size as Content-Length, whatever meta.json claims", async () => {
    const folder = put("telegram", REF_A);
    writeFileSync(join(folder, "meta.json"), JSON.stringify({ name: "a.bin", mimeType: "x/y", size: 3, createdAt: Date.now() }));
    const { base, cookie } = await start();

    const response = await fetch(`${base}/files/telegram/${REF_A}`, { headers: { cookie } });

    expect(response.headers.get("content-length")).toBe(String(BYTES.length));
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES);
  });

  it("serves an account's area, @ and all", async () => {
    put("telegram@work", REF_A);
    const { base, cookie } = await start();
    const response = await fetch(`${base}/files/telegram@work/${REF_A}`, { headers: { cookie } });
    expect(response.status).toBe(200);
  });

  it("answers 404 for a missing, expired or malformed request, alike", async () => {
    put("telegram", REF_A, "old.txt", Date.now() - 8 * DAY);
    const { base, cookie } = await start();
    const get = (path: string) => fetch(`${base}${path}`, { headers: { cookie } });

    for (const path of [
      `/files/telegram/${REF_A}`, // expired
      `/files/telegram/${"b".repeat(32)}`, // never existed
      `/files/telegram/${REF_A.toUpperCase()}`,
      "/files/telegram/..",
      "/files/telegram/%2e%2e",
      `/files/..%2f..%2fetc/${REF_A}`,
      "/files/telegram/short",
      `/files/Telegram/${REF_A}`,
    ]) {
      const response = await get(path);
      expect(response.status, path).toBe(404);
    }
  });

  it("refuses to follow a symlink out of the store", async () => {
    const secret = join(dir, "secret.txt");
    writeFileSync(secret, "do not serve");
    const folder = put("telegram", REF_A);
    rmSync(join(folder, "blob"));
    symlinkSync(secret, join(folder, "blob"));
    const { base, cookie } = await start();

    const response = await fetch(`${base}/files/telegram/${REF_A}`, { headers: { cookie } });

    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("do not serve");
  });

  it("sends a signed-out browser navigation to the panel page, with the target in the fragment", async () => {
    put("telegram", REF_A);
    const { base } = await start();

    const response = await fetch(`${base}/files/telegram/${REF_A}`, {
      headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
      redirect: "manual",
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`/#download=telegram/${REF_A}`);
  });

  it("answers a signed-out script fetch with 401, as every other route does", async () => {
    put("telegram", REF_A);
    const { base } = await start();

    const response = await fetch(`${base}/files/telegram/${REF_A}`, { headers: { accept: "*/*" }, redirect: "manual" });

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "sign_in_required" });
  });

  it("does not redirect a signed-out navigation to a malformed path", async () => {
    const { base } = await start();
    const response = await fetch(`${base}/files/telegram/nope`, { headers: { accept: "text/html" }, redirect: "manual" });
    expect(response.status).toBe(401);
  });

  it("answers 404 when this panel has no file directory", async () => {
    const { server, listen } = createPanel({
      passphrase: PASSPHRASE,
      configPath: join(dir, "panel.json"),
      catalogPath: join(dir, "catalog.json"),
      sources: { cli: "true", envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
      updates: null,
      iconFetcher: null,
      port: 0,
    });
    const address = await listen();
    stop = () => new Promise<void>((done) => server.close(() => done()));
    const base = `http://127.0.0.1:${address.port}`;
    const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ passphrase: PASSPHRASE }) });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect((await fetch(`${base}/files/telegram/${REF_A}`, { headers: { cookie } })).status).toBe(404);
  });
});

describe("serveStoredFile on an aborted download", () => {
  it("destroys the file stream when the client goes away mid-body", async () => {
    const folder = put("telegram", REF_A);
    const big = Buffer.alloc(32 * 1024 * 1024, 1);
    writeFileSync(join(folder, "blob"), big);
    writeFileSync(
      join(folder, "meta.json"),
      JSON.stringify({ name: "big.bin", mimeType: "x/y", size: big.length, createdAt: Date.now() }),
    );
    let opened: ReadStream | undefined;
    const server = createServer((request, response) => {
      serveStoredFile(request, response, config(), { area: "telegram", ref: REF_A, kind: "stored" }, (path) => {
        opened = createReadStream(path);
        return opened;
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address() as { port: number };
    try {
      await new Promise<void>((done) => {
        const request = httpGet({ host: "127.0.0.1", port: address.port, path: "/" }, (response) => {
          response.once("data", () => {
            request.destroy();
            done();
          });
        });
        request.on("error", () => undefined);
      });
      await vi.waitFor(() => expect(opened?.destroyed).toBe(true), { timeout: 5000 });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  });
});

describe("the helpers", () => {
  it("parseFilePath accepts only the shapes the store writes", () => {
    expect(parseFilePath(`/files/telegram/${REF_A}`)).toEqual({ area: "telegram", ref: REF_A, kind: "stored" });
    expect(parseFilePath(`/files/telegram@work/${REF_A}`)).toEqual({ area: "telegram@work", ref: REF_A, kind: "stored" });
    expect(parseFilePath(`/files/telegram/${REF_A}/x`)).toBeUndefined();
    expect(parseFilePath("/files/telegram/..")).toBeUndefined();
  });

  it("treats a request as a navigation only when it is a GET that accepts HTML", () => {
    const req = (method: string, accept?: string) => ({ method, headers: accept === undefined ? {} : { accept } }) as never;
    expect(isNavigation(req("GET", "text/html,application/xhtml+xml"))).toBe(true);
    expect(isNavigation(req("GET", "*/*"))).toBe(false);
    expect(isNavigation(req("GET"))).toBe(false);
    expect(isNavigation(req("POST", "text/html"))).toBe(false);
  });

  it("contentDisposition cannot be broken out of by the name", () => {
    const header = contentDisposition('evil"; filename=x\r\nSet-Cookie: a=b é.txt');
    expect(header).not.toMatch(/[\r\n]/);
    expect(header.startsWith("attachment; ")).toBe(true);
    expect(header).toContain("filename*=UTF-8''evil%22%3B%20filename%3Dx%0D%0ASet-Cookie%3A%20a%3Db%20%C3%A9.txt");
    expect(header).toContain('filename="evil__ filename=x__Set-Cookie: a=b _.txt"');
  });
});

describe("the page's half of the download", () => {
  it("keeps its patterns equal to the store's", () => {
    expect(AREA.source).toBe(FILE_AREA_PATTERN.source);
    expect(REF.source).toBe(FILE_REF_PATTERN.source);
  });

  it("parses a download fragment, and nothing else", () => {
    expect(parseDownloadHash(`#download=telegram/${REF_A}`)).toEqual({ area: "telegram", ref: REF_A });
    expect(parseDownloadHash(`#download=telegram@work/${REF_A}`)).toEqual({ area: "telegram@work", ref: REF_A });
    for (const hash of ["", "#", "#download=", "#download=telegram", `#download=../${REF_A}`, "#download=telegram/short", `#download=telegram/${REF_A}/x`, `#other=telegram/${REF_A}`, `#download=Telegram/${REF_A}`]) {
      expect(parseDownloadHash(hash), hash).toBeNull();
    }
  });

  it("reads the file name from Content-Disposition, preferring the UTF-8 form", () => {
    expect(filenameFromDisposition(`attachment; filename="a b.txt"; filename*=UTF-8''%C3%A9%20b.txt`, "x")).toBe("é b.txt");
    expect(filenameFromDisposition('attachment; filename="plain.txt"', "x")).toBe("plain.txt");
    expect(filenameFromDisposition("attachment; filename*=UTF-8''%E0%A4%A", "x")).toBe("x");
    expect(filenameFromDisposition(null, "x")).toBe("x");
  });

  it("fetches same-origin, saves with the server's name, and tells a 404 from a failure", async () => {
    const saved: Array<[number, string]> = [];
    const save = (blob: Blob, name: string) => void saved.push([blob.size, name]);
    const target = { area: "telegram", ref: REF_A };
    const requested: string[] = [];
    const answer = (init: ResponseInit, body: ConstructorParameters<typeof Response>[0] = BYTES) =>
      (async (input: unknown) => {
        requested.push(String(input));
        return new Response(body, init);
      }) as unknown as typeof fetch;

    const ok = await downloadStored(target, save, answer({ status: 200, headers: { "content-disposition": `attachment; filename*=UTF-8''a.jpg` } }));
    expect(ok).toEqual({ outcome: "saved", name: "a.jpg" });
    expect(saved).toEqual([[BYTES.length, "a.jpg"]]);
    expect(requested).toEqual([`/files/telegram/${REF_A}`]);

    expect(await downloadStored(target, save, answer({ status: 404 }, "{}"))).toEqual({ outcome: "missing" });
    expect(await downloadStored(target, save, answer({ status: 401 }, "{}"))).toEqual({ outcome: "failed" });
    expect(await downloadStored(target, save, (async () => { throw new Error("offline"); }) as unknown as typeof fetch)).toEqual({ outcome: "failed" });
    expect(saved).toHaveLength(1);
  });
});
