import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FILE_REF_PATTERN,
  FILE_UPLOADS_DIR,
  deleteStoredFile,
  listStoredFiles,
  locateStoredFile,
  measureFiles,
} from "./file-area.js";

const DAY = 24 * 60 * 60 * 1000;
const REF = "0123456789abcdef0123456789abcdef";
const REF_B = "b".repeat(32);

describe("the uploads folder of an area", () => {
  let dir: string;
  const now = Date.UTC(2026, 11, 9);
  const config = () => ({ dir, ttlMs: 7 * DAY });

  function put(area: string, ref: string, kind: "stored" | "upload", createdAt = now, content = "bytes"): string {
    const folder = kind === "upload" ? join(dir, area, "uploads", ref) : join(dir, area, ref);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "blob"), content);
    writeFileSync(
      join(folder, "meta.json"),
      JSON.stringify({ name: `${ref.slice(0, 4)}.txt`, mimeType: "text/plain", size: content.length, createdAt }),
    );
    return folder;
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pontix-uploads-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("is never a ref, so a walk of an area's refs steps over it", () => {
    expect(FILE_UPLOADS_DIR).toBe("uploads");
    expect(FILE_REF_PATTERN.test(FILE_UPLOADS_DIR)).toBe(false);
  });

  it("locates an upload long past the retention, and a stored file only in its own place", () => {
    put("telegram", REF, "upload", now - 365 * DAY);
    expect(locateStoredFile(config(), "telegram", REF, now, "upload")?.meta.name).toBe("0123.txt");
    expect(locateStoredFile(config(), "telegram", REF, now)).toBeUndefined();
    put("telegram", REF_B, "stored");
    expect(locateStoredFile(config(), "telegram", REF_B, now, "upload")).toBeUndefined();
  });

  it("refuses a symlinked uploads folder", () => {
    const outside = mkdtempSync(join(tmpdir(), "pontix-outside-"));
    try {
      const folder = put("telegram", REF, "upload");
      mkdirSync(join(outside, REF));
      writeFileSync(join(outside, REF, "meta.json"), readFileSync(join(folder, "meta.json")));
      writeFileSync(join(outside, REF, "blob"), "s");
      rmSync(join(dir, "telegram", "uploads"), { recursive: true });
      symlinkSync(outside, join(dir, "telegram", "uploads"));
      expect(locateStoredFile(config(), "telegram", REF, now, "upload")).toBeUndefined();
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("lists both origins, leaves out what is expired, and narrows by area and kind", async () => {
    put("telegram", REF, "stored", now - DAY);
    put("telegram", "c".repeat(32), "stored", now - 8 * DAY);
    put("telegram", REF_B, "upload", now - 30 * DAY);
    put("gcal", "d".repeat(32), "upload", now);
    mkdirSync(join(dir, "telegram", "not-a-ref"));
    mkdirSync(join(dir, "Not_An_Area"));

    const all = await listStoredFiles(config(), { now });
    expect(all.map((file) => [file.area, file.kind, file.ref.slice(0, 1)])).toEqual([
      ["gcal", "upload", "d"],
      ["telegram", "stored", "0"],
      ["telegram", "upload", "b"],
    ]);
    expect(all.find((file) => file.kind === "stored")?.expiresAt).toBe(now - DAY + 7 * DAY);
    expect(all.find((file) => file.kind === "upload")?.expiresAt).toBeNull();

    expect(await listStoredFiles(config(), { now, area: "telegram", kind: "upload" })).toHaveLength(1);
    expect(await listStoredFiles(config(), { now, area: "../etc" })).toEqual([]);
    expect(await listStoredFiles({ dir: join(dir, "absent"), ttlMs: DAY }, { now })).toEqual([]);
  });

  it("counts uploads toward what the store holds", async () => {
    put("telegram", REF, "stored", now, "12345");
    const before = await measureFiles(dir);
    // The 3 blob bytes plus its meta.json, which is a file in the folder too.
    put("telegram", REF_B, "upload", now, "123");
    const meta = readFileSync(join(dir, "telegram", "uploads", REF_B, "meta.json")).length;
    expect(await measureFiles(dir)).toBe(before + 3 + meta);
  });

  it("deletes one file's folder, and only that one", async () => {
    put("telegram", REF, "upload");
    put("telegram", REF, "stored");
    expect(await deleteStoredFile(config(), "telegram", REF, "upload")).toBe(true);
    expect(locateStoredFile(config(), "telegram", REF, now, "upload")).toBeUndefined();
    expect(locateStoredFile(config(), "telegram", REF, now)).toBeDefined();
    expect(await deleteStoredFile(config(), "telegram", REF, "upload")).toBe(false);
  });

  it("will not delete through a malformed name or a symlink", async () => {
    const outside = mkdtempSync(join(tmpdir(), "pontix-outside-"));
    try {
      writeFileSync(join(outside, "keep"), "k");
      for (const [area, ref] of [["..", REF], ["telegram", ".."], ["telegram", REF.toUpperCase()], ["tele/gram", REF]] as const) {
        expect(await deleteStoredFile(config(), area, ref)).toBe(false);
      }
      mkdirSync(join(dir, "telegram"), { recursive: true });
      symlinkSync(outside, join(dir, "telegram", REF));
      expect(await deleteStoredFile(config(), "telegram", REF)).toBe(false);
      rmSync(join(dir, "telegram", REF));
      symlinkSync(outside, join(dir, "telegram", "uploads"));
      expect(await deleteStoredFile(config(), "telegram", REF, "upload")).toBe(false);
      expect(readFileSync(join(outside, "keep"), "utf8")).toBe("k");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
