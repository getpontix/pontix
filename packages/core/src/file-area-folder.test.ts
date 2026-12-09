import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { INCOMPLETE_UPLOAD_GRACE_MS, listStoredFiles, resolveStoredFolder, staleIncompleteUpload } from "./file-area.js";

const DAY = 24 * 60 * 60 * 1000;
const REF = "0123456789abcdef0123456789abcdef";

let dir: string;
let outside: string;
const now = Date.UTC(2026, 11, 9);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-folder-"));
  outside = mkdtempSync(join(tmpdir(), "pontix-outside-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

function touch(path: string, at: number): void {
  utimesSync(path, at / 1000, at / 1000);
}

describe("resolveStoredFolder, the one guard for every path", () => {
  it("is the file's folder for a stored file and for an upload, and the parent when no ref is given", () => {
    mkdirSync(join(dir, "telegram", "uploads", REF), { recursive: true });
    mkdirSync(join(dir, "telegram", REF));
    expect(resolveStoredFolder(dir, "telegram", "stored", REF)).toBe(join(dir, "telegram", REF));
    expect(resolveStoredFolder(dir, "telegram", "upload", REF)).toBe(join(dir, "telegram", "uploads", REF));
    expect(resolveStoredFolder(dir, "telegram", "stored")).toBe(join(dir, "telegram"));
    expect(resolveStoredFolder(dir, "telegram", "upload")).toBe(join(dir, "telegram", "uploads"));
  });

  it("refuses a malformed area or ref and anything that is not there", () => {
    mkdirSync(join(dir, "telegram", REF), { recursive: true });
    for (const [area, ref] of [["..", REF], ["tele/gram", REF], ["Telegram", REF], ["telegram", ".."], ["telegram", REF.toUpperCase()], ["telegram", `${REF}/..`], ["telegram", "f".repeat(32)]] as const) {
      expect(resolveStoredFolder(dir, area, "stored", ref), `${area} ${ref}`).toBeUndefined();
    }
    expect(resolveStoredFolder(dir, "gcal", "stored")).toBeUndefined();
    expect(resolveStoredFolder(dir, "telegram", "upload")).toBeUndefined();
  });

  it("refuses a link at any step: the area, the uploads folder, or the folder itself", () => {
    mkdirSync(join(outside, REF), { recursive: true });
    symlinkSync(outside, join(dir, "gcal"));
    expect(resolveStoredFolder(dir, "gcal", "stored", REF)).toBeUndefined();
    expect(resolveStoredFolder(dir, "gcal", "upload")).toBeUndefined();

    mkdirSync(join(dir, "telegram"));
    symlinkSync(outside, join(dir, "telegram", "uploads"));
    expect(resolveStoredFolder(dir, "telegram", "upload")).toBeUndefined();
    expect(resolveStoredFolder(dir, "telegram", "upload", REF)).toBeUndefined();

    symlinkSync(outside, join(dir, "telegram", REF));
    expect(resolveStoredFolder(dir, "telegram", "stored", REF)).toBeUndefined();
  });

  it("refuses a ref that is a plain file rather than a folder", () => {
    mkdirSync(join(dir, "telegram"));
    writeFileSync(join(dir, "telegram", REF), "x");
    expect(resolveStoredFolder(dir, "telegram", "stored", REF)).toBeUndefined();
  });
});

describe("listing in a stable order", () => {
  function put(ref: string, createdAt: number): void {
    const folder = join(dir, "telegram", "uploads", ref);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "blob"), "x");
    writeFileSync(join(folder, "meta.json"), JSON.stringify({ name: "n", mimeType: "x/y", size: 1, createdAt }));
  }

  it("breaks a tie in the time by ref, whatever order the directory lists them in", async () => {
    const refs = ["c".repeat(32), "a".repeat(32), "b".repeat(32)];
    for (const ref of refs) put(ref, now);
    put("0".repeat(32), now - 1);
    const listed = await listStoredFiles({ dir, ttlMs: DAY }, { now, kind: "upload" });
    expect(listed.map((file) => file.ref[0])).toEqual(["0", "a", "b", "c"]);
  });
});

describe("an interrupted upload", () => {
  const folder = () => join(dir, "telegram", "uploads", REF);

  function leave(files: Record<string, string>, touchedAt: number): void {
    mkdirSync(folder(), { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(folder(), name), content);
      touch(join(folder(), name), touchedAt);
    }
    touch(folder(), touchedAt);
  }

  it("is stale once nothing in it has been touched for the grace period, and reports what it holds", async () => {
    leave({ "blob.part": "12345" }, now - INCOMPLETE_UPLOAD_GRACE_MS - 1000);
    await expect(staleIncompleteUpload(folder(), now)).resolves.toMatchObject({ bytes: 5 });
  });

  it("is left alone inside the grace period, because an upload in progress looks the same", async () => {
    leave({ "blob.part": "12345" }, now - INCOMPLETE_UPLOAD_GRACE_MS + 60_000);
    await expect(staleIncompleteUpload(folder(), now)).resolves.toBeUndefined();
  });

  it("is judged by its newest file, so a slow upload that keeps writing is not stale", async () => {
    leave({ "blob.part": "12345" }, now - DAY);
    touch(join(folder(), "blob.part"), now - 1000);
    await expect(staleIncompleteUpload(folder(), now)).resolves.toBeUndefined();
  });

  it("is not stale when it is a whole file, however old", async () => {
    leave({ blob: "12345", "meta.json": JSON.stringify({ name: "n", mimeType: "x/y", size: 5, createdAt: now - DAY }) }, now - DAY);
    await expect(staleIncompleteUpload(folder(), now)).resolves.toBeUndefined();
  });

  it("is stale with a blob but no valid meta.json, and with a meta.json but no blob", async () => {
    leave({ blob: "12345", "meta.json": "{" }, now - DAY);
    await expect(staleIncompleteUpload(folder(), now)).resolves.toBeDefined();
    rmSync(folder(), { recursive: true });
    leave({ "meta.json": JSON.stringify({ name: "n", mimeType: "x/y", size: 5, createdAt: 1 }) }, now - DAY);
    await expect(staleIncompleteUpload(folder(), now)).resolves.toBeDefined();
  });

  it("is listed as incomplete, with its size, once stale, so the owner can delete it; never before", async () => {
    leave({ "blob.part": "12345" }, now - DAY);
    const listed = await listStoredFiles({ dir, ttlMs: DAY }, { now });
    expect(listed).toMatchObject([{ area: "telegram", ref: REF, kind: "upload", incomplete: true, size: 5, expiresAt: null }]);

    rmSync(folder(), { recursive: true });
    leave({ "blob.part": "12345" }, now - 1000);
    expect(await listStoredFiles({ dir, ttlMs: DAY }, { now })).toEqual([]);
  });
});
