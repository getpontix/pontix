import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretStore } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseFilesRoute, type FilesAnswer, type UploadAnswer } from "./files-api.js";
import { parseFilePath } from "./files-route.js";
import { createPanel } from "./server.js";

/**
 * The panel's file area, through its HTTP API: list, upload, delete, and the
 * download of an upload. The store is a real directory; the CLI is a script
 * that answers `inspect` with two installed connectors.
 */
const PASSPHRASE = "a-long-enough-passphrase";
const KEY = "0123456789abcdef0123456789abcdef";
const DAY = 24 * 60 * 60 * 1000;
const REF_A = "0123456789abcdef0123456789abcdef";
const REF_B = "fedcba9876543210fedcba9876543210";

const INSPECT = {
  modules: ["telegram", "gcal"].map((id) => ({
    id,
    displayName: id,
    homepage: `https://${id}.example`,
    sourceKind: "official_api",
    category: "messaging",
    credentials: [{ name: "token", env: `PONTIX_${id.toUpperCase()}_TOKEN`, required: true, secret: true, description: "" }],
    tools: [],
  })),
};

let dir: string;
let filesDir: string;
let stop: () => Promise<void>;
let base: string;
let cookie: string;
let token: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-files-api-"));
  filesDir = join(dir, "files");
  mkdirSync(filesDir);
});
afterEach(async () => {
  await stop?.();
  rmSync(dir, { recursive: true, force: true });
});

function fakeCli(): string {
  const path = join(dir, "fake-pontix");
  writeFileSync(path, `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(INSPECT)}\nJSON\n`);
  chmodSync(path, 0o755);
  return path;
}

interface Limits {
  readonly maxBytes?: number;
  readonly maxTotalBytes?: number;
}

async function start(limits: Limits = {}, open = false): Promise<void> {
  const store = SecretStore.open(join(dir, "secrets.json"), KEY);
  const { server, listen } = createPanel({
    ...(open ? { openAccess: true } : { passphrase: PASSPHRASE }),
    configPath: join(dir, "panel.json"),
    catalogPath: join(dir, "catalog.json"),
    secrets: store,
    sources: { cli: fakeCli(), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons"), accountsFile: join(dir, "accounts.json") },
    files: {
      dir: filesDir,
      ttlMs: 7 * DAY,
      maxBytes: limits.maxBytes ?? 50 * 1024 * 1024,
      maxTotalBytes: limits.maxTotalBytes ?? 1024 * 1024 * 1024,
    },
    updates: null,
    iconFetcher: null,
    port: 0,
  });
  const address = await listen();
  base = `http://127.0.0.1:${address.port}`;
  stop = () => new Promise<void>((done) => server.close(() => done()));
  if (open) return;
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASSPHRASE }),
  });
  token = ((await login.json()) as { token: string }).token;
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

const signed = (extra: Record<string, string> = {}): Record<string, string> => ({ cookie, "x-pontix-token": token, ...extra });

function put(area: string, ref: string, kind: "stored" | "upload", content = "bytes", createdAt = Date.now(), name = "n.txt"): string {
  const folder = kind === "upload" ? join(filesDir, area, "uploads", ref) : join(filesDir, area, ref);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "blob"), content);
  writeFileSync(join(folder, "meta.json"), JSON.stringify({ name, mimeType: "text/plain", size: content.length, createdAt }));
  return folder;
}

function upload(area: string, body: string | Uint8Array, headers: Record<string, string> = signed()): Promise<Response> {
  return fetch(`${base}/api/files/${area}/uploads`, { method: "POST", headers, body });
}

/** Every file below the uploads folders: what an upload left on disk. */
function leftBehind(area: string): string[] {
  const uploads = join(filesDir, area, "uploads");
  return existsSync(uploads) ? readdirSync(uploads) : [];
}

describe("parseFilesRoute", () => {
  it("knows the four routes and nothing else", () => {
    expect(parseFilesRoute("GET", "/api/files")).toEqual({ action: "list" });
    expect(parseFilesRoute("POST", "/api/files/telegram/uploads")).toEqual({ action: "upload", area: "telegram" });
    expect(parseFilesRoute("DELETE", `/api/files/telegram@work/${REF_A}`)).toEqual({ action: "delete", area: "telegram@work", ref: REF_A, kind: "stored" });
    expect(parseFilesRoute("DELETE", `/api/files/telegram/uploads/${REF_A}`)).toEqual({ action: "delete", area: "telegram", ref: REF_A, kind: "upload" });
  });

  it("refuses a malformed area or ref, a wrong method and a longer path", () => {
    for (const [method, path] of [
      ["DELETE", "/api/files/telegram/..", ],
      ["DELETE", `/api/files/%2e%2e/${REF_A}`],
      ["DELETE", `/api/files/Telegram/${REF_A}`],
      ["DELETE", `/api/files/telegram/${REF_A.toUpperCase()}`],
      ["DELETE", `/api/files/telegram/uploads/uploads/${REF_A}`],
      ["DELETE", "/api/files/telegram/uploads"],
      ["POST", "/api/files/../uploads"],
      ["POST", "/api/files/telegram/uploads/x"],
      ["POST", "/api/files"],
      ["GET", "/api/files/telegram/uploads"],
      ["PUT", "/api/files"],
    ] as const) {
      expect(parseFilesRoute(method, path), `${method} ${path}`).toBeUndefined();
    }
  });

  it("tells an upload's download path from a stored file's", () => {
    expect(parseFilePath(`/files/telegram/uploads/${REF_A}`)).toEqual({ area: "telegram", ref: REF_A, kind: "upload" });
    expect(parseFilePath("/files/telegram/uploads")).toBeUndefined();
    expect(parseFilePath(`/files/telegram/other/${REF_A}`)).toBeUndefined();
  });
});

describe("GET /api/files", () => {
  it("needs a session", async () => {
    await start();
    expect((await fetch(`${base}/api/files`)).status).toBe(401);
  });

  it("lists stored files and uploads with where, how big and when they expire, plus the limits", async () => {
    await start({ maxBytes: 1000, maxTotalBytes: 5000 });
    const now = Date.now();
    put("telegram", REF_A, "stored", "12345", now - DAY, "photo.jpg");
    put("telegram", REF_B, "upload", "123", now - 30 * DAY, "cv.pdf");
    put("gcal", "c".repeat(32), "stored", "x", now - 8 * DAY); // expired: not listed

    const answer = (await (await fetch(`${base}/api/files`, { headers: { cookie } })).json()) as FilesAnswer;

    expect(answer.dir).toBe(filesDir);
    expect([answer.maxBytes, answer.maxTotalBytes, answer.ttlMs]).toEqual([1000, 5000, 7 * DAY]);
    expect(answer.usedBytes).toBeGreaterThan(5 + 3);
    expect(answer.files.map((file) => [file.area, file.kind, file.name, file.size, file.expiresAt])).toEqual([
      ["telegram", "stored", "photo.jpg", 5, now - DAY + 7 * DAY],
      ["telegram", "upload", "cv.pdf", 3, null],
    ]);
  });

  it("is an empty list, not an error, before anything was ever stored", async () => {
    rmSync(filesDir, { recursive: true });
    await start();
    const answer = (await (await fetch(`${base}/api/files`, { headers: { cookie } })).json()) as FilesAnswer;
    expect(answer.files).toEqual([]);
    expect(answer.usedBytes).toBe(0);
  });
});

describe("DELETE /api/files/<area>/[uploads/]<ref>", () => {
  const del = (path: string, headers: Record<string, string> = signed()) => fetch(`${base}${path}`, { method: "DELETE", headers });

  it("needs a session and the CSRF header, and removes nothing without them", async () => {
    await start();
    const folder = put("telegram", REF_A, "stored");
    expect((await del(`/api/files/telegram/${REF_A}`, {})).status).toBe(401);
    expect((await del(`/api/files/telegram/${REF_A}`, { cookie })).status).toBe(403);
    expect((await del(`/api/files/telegram/${REF_A}`, { cookie, "x-pontix-token": "wrong" })).status).toBe(403);
    expect(existsSync(folder)).toBe(true);
  });

  it("deletes a stored file, and only that one", async () => {
    await start();
    const folder = put("telegram", REF_A, "stored");
    const other = put("telegram", REF_B, "stored");
    const response = await del(`/api/files/telegram/${REF_A}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: true });
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(other)).toBe(true);
    expect((await del(`/api/files/telegram/${REF_A}`)).status).toBe(404);
  });

  it("deletes an upload through its own path, never the stored file with the same ref", async () => {
    await start();
    const stored = put("telegram", REF_A, "stored");
    const uploaded = put("telegram", REF_A, "upload");
    expect((await del(`/api/files/telegram/uploads/${REF_A}`)).status).toBe(200);
    expect(existsSync(uploaded)).toBe(false);
    expect(existsSync(stored)).toBe(true);
  });

  it("deletes the leftovers of a connector that is no longer installed", async () => {
    await start();
    const folder = put("removed-connector", REF_A, "stored");
    expect((await del(`/api/files/removed-connector/${REF_A}`)).status).toBe(200);
    expect(existsSync(folder)).toBe(false);
  });

  it("answers 404 to traversal and malformed names, touching nothing", async () => {
    await start();
    const keep = put("telegram", REF_A, "stored");
    writeFileSync(join(dir, "outside.txt"), "outside");
    for (const path of [
      `/api/files/%2e%2e/${REF_A}`,
      `/api/files/telegram/%2e%2e%2f%2e%2e%2foutside.txt`,
      `/api/files/telegram%2f..%2f../${REF_A}`,
      `/api/files/telegram/${REF_A.toUpperCase()}`,
      `/api/files/telegram/uploads/..`,
      `/api/files/telegram/${REF_A}/blob`,
    ]) {
      expect((await del(path)).status, path).toBe(404);
    }
    expect(existsSync(keep)).toBe(true);
    expect(readFileSync(join(dir, "outside.txt"), "utf8")).toBe("outside");
  });

  it("does not follow a symlink out of the store", async () => {
    await start();
    const outside = join(dir, "elsewhere");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    mkdirSync(join(filesDir, "telegram"));
    symlinkSync(outside, join(filesDir, "telegram", REF_A));
    symlinkSync(outside, join(filesDir, "gcal"));
    expect((await del(`/api/files/telegram/${REF_A}`)).status).toBe(404);
    expect((await del(`/api/files/gcal/${REF_A}`)).status).toBe(404);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
  });
});

describe("POST /api/files/<area>/uploads", () => {
  it("needs a session and the CSRF header, and stores nothing without them", async () => {
    await start();
    expect((await upload("telegram", "data", {})).status).toBe(401);
    expect((await upload("telegram", "data", { cookie })).status).toBe(403);
    expect((await upload("telegram", "data", { cookie, "x-pontix-token": "wrong" })).status).toBe(403);
    expect(existsSync(join(filesDir, "telegram"))).toBe(false);
  });

  it("stores the bytes under <area>/uploads/<ref>, with a cleaned name, and answers what it kept", async () => {
    await start();
    const body = new Uint8Array([1, 2, 3, 250, 0, 65]);
    const response = await upload("telegram", body, signed({ "x-pontix-file-name": encodeURIComponent("../../My CV (final).pdf"), "content-type": "application/pdf" }));

    expect(response.status).toBe(201);
    const answer = (await response.json()) as UploadAnswer;
    expect(answer).toMatchObject({ area: "telegram", name: "My CV (final).pdf", mimeType: "application/pdf", size: 6 });
    expect(answer.ref).toMatch(/^[0-9a-f]{32}$/);
    const folder = join(filesDir, "telegram", "uploads", answer.ref);
    expect(new Uint8Array(readFileSync(join(folder, "blob")))).toEqual(body);
    expect(readdirSync(folder).sort()).toEqual(["blob", "meta.json"]);
    expect(JSON.parse(readFileSync(join(folder, "meta.json"), "utf8"))).toMatchObject({ name: "My CV (final).pdf", size: 6 });
  });

  it("falls back to a plain name and type when the browser sent none that are usable", async () => {
    await start();
    const response = await upload("telegram", "x", signed({ "x-pontix-file-name": "%E0%A4%A", "content-type": "not a type" }));
    expect(await response.json()).toMatchObject({ name: "file", mimeType: "application/octet-stream" });
  });

  it("is listed as one that never expires, and downloads as an attachment", async () => {
    await start();
    const { ref } = (await (await upload("gcal", "hello", signed({ "x-pontix-file-name": "note.txt", "content-type": "text/html" }))).json()) as UploadAnswer;

    const listed = (await (await fetch(`${base}/api/files`, { headers: { cookie } })).json()) as FilesAnswer;
    expect(listed.files).toMatchObject([{ area: "gcal", kind: "upload", ref, name: "note.txt", expiresAt: null }]);

    const download = await fetch(`${base}/files/gcal/uploads/${ref}`, { headers: { cookie } });
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("hello");
    // Whatever type the browser claimed, it is bytes to save and never a page.
    expect(download.headers.get("content-type")).toBe("application/octet-stream");
    expect(download.headers.get("content-disposition")).toMatch(/^attachment; /);
    expect(download.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    // The same ref is not a connector's stored file.
    expect((await fetch(`${base}/files/gcal/${ref}`, { headers: { cookie } })).status).toBe(404);
  });

  it("is not served without a session, and a navigation is not sent to the sign-in hash", async () => {
    await start();
    const { ref } = (await (await upload("gcal", "hello")).json()) as UploadAnswer;
    const anonymous = await fetch(`${base}/files/gcal/uploads/${ref}`, { headers: { accept: "text/html" }, redirect: "manual" });
    expect(anonymous.status).toBe(401);
  });

  it("refuses an area that is no installed connector, creating no folder for it", async () => {
    await start();
    for (const area of ["nonexistent", "telegram@nobody"]) {
      expect((await upload(area, "x")).status, area).toBe(404);
      expect(existsSync(join(filesDir, area))).toBe(false);
    }
  });

  it("refuses a malformed area as a route that does not exist", async () => {
    await start();
    const response = await fetch(`${base}/api/files/%2e%2e/uploads`, { method: "POST", headers: signed(), body: "x" });
    expect(response.status).toBe(404);
    expect(existsSync(join(dir, "uploads"))).toBe(false);
  });

  it("refuses a file whose declared length is over the per-file cap, before keeping anything", async () => {
    await start({ maxBytes: 100 });
    const response = await upload("telegram", new Uint8Array(101));
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "file_too_large" });
    expect(leftBehind("telegram")).toEqual([]);
  });

  it("stops a stream that outgrows the cap while it is still arriving, and removes what it wrote", async () => {
    await start({ maxBytes: 100 });
    // No length is declared (chunked), so only the running count can catch it.
    const chunks = [new Uint8Array(60), new Uint8Array(60), new Uint8Array(60)];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });
    const response = await fetch(`${base}/api/files/telegram/uploads`, { method: "POST", headers: signed(), body, duplex: "half" } as RequestInit);
    expect(response.status).toBe(413);
    expect(leftBehind("telegram")).toEqual([]);
  });

  it("accepts a file exactly at the cap", async () => {
    await start({ maxBytes: 100 });
    expect((await upload("telegram", new Uint8Array(100))).status).toBe(201);
  });

  it("refuses an empty file", async () => {
    await start();
    const response = await upload("telegram", new Uint8Array(0));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "empty_file" });
    expect(leftBehind("telegram")).toEqual([]);
  });

  it("refuses when the whole store is full, counting what connectors stored", async () => {
    await start({ maxBytes: 1000, maxTotalBytes: 500 });
    put("gcal", REF_A, "stored", "x".repeat(400));
    const response = await upload("telegram", new Uint8Array(200));
    expect(response.status).toBe(507);
    expect(await response.json()).toEqual({ error: "store_full" });
    expect(leftBehind("telegram")).toEqual([]);
  });

  it("counts its own uploads toward the total, and refuses the one that passes it, streamed or not", async () => {
    await start({ maxBytes: 1000, maxTotalBytes: 1000 });
    expect((await upload("telegram", new Uint8Array(500))).status).toBe(201);
    // meta.json counts as well, so a second 500 cannot fit.
    expect((await upload("telegram", new Uint8Array(500))).status).toBe(507);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(500));
        controller.close();
      },
    });
    const streamed = await fetch(`${base}/api/files/telegram/uploads`, { method: "POST", headers: signed(), body, duplex: "half" } as RequestInit);
    expect(streamed.status).toBe(507);
    expect(leftBehind("telegram")).toHaveLength(1);
  });

  it("refuses to write through a symlinked area or uploads folder", async () => {
    await start();
    const outside = join(dir, "elsewhere");
    mkdirSync(outside);
    symlinkSync(outside, join(filesDir, "telegram"));
    mkdirSync(join(filesDir, "gcal"));
    symlinkSync(outside, join(filesDir, "gcal", "uploads"));

    expect((await upload("telegram", "x")).status).toBe(400);
    expect((await upload("gcal", "x")).status).toBe(400);
    expect(readdirSync(outside)).toEqual([]);
  });

  it("leaves the folders it makes private to the owner", async () => {
    await start();
    const { ref } = (await (await upload("telegram", "x")).json()) as UploadAnswer;
    if (process.platform !== "win32") {
      expect(statSync(join(filesDir, "telegram", "uploads", ref)).mode & 0o777).toBe(0o700);
      expect(statSync(join(filesDir, "telegram", "uploads", ref, "blob")).mode & 0o777).toBe(0o600);
    }
  });

  it("works on a panel with no front door, which has no token to send", async () => {
    await start({}, true);
    const response = await fetch(`${base}/api/files/telegram/uploads`, { method: "POST", body: "x" });
    expect(response.status).toBe(201);
  });
});

describe("a panel with no file store", () => {
  it("answers 501 instead of a route that pretends to work", async () => {
    const { server, listen } = createPanel({
      openAccess: true,
      configPath: join(dir, "panel.json"),
      catalogPath: join(dir, "catalog.json"),
      sources: { cli: fakeCli(), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
      updates: null,
      iconFetcher: null,
      port: 0,
    });
    const address = await listen();
    stop = () => new Promise<void>((done) => server.close(() => done()));
    expect((await fetch(`http://127.0.0.1:${address.port}/api/files`)).status).toBe(501);
  });
});
