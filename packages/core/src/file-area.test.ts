import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isAccountName } from "./accounts.js";
import { DEFAULT_PANEL_PORT, FILE_AREA_PATTERN, fileAreaName, locateStoredFile, parseFileMeta, readFilesConfig, readFilesDir, readFilesServing } from "./file-area.js";

const DAY = 24 * 60 * 60 * 1000;
const REF = "0123456789abcdef0123456789abcdef";

describe("fileAreaName", () => {
  it("is the module, then @account for a named account", () => {
    expect(fileAreaName("telegram")).toBe("telegram");
    expect(fileAreaName("telegram", "work")).toBe("telegram@work");
  });
  it("refuses a name that could be a path", () => {
    expect(() => fileAreaName("../x")).toThrow(expect.objectContaining({ name: "PontixError", code: "invalid_input" }));
    expect(() => fileAreaName("telegram", "a/b")).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });
  it("accepts exactly the account names the account rule accepts", () => {
    const names = ["a", "work", "a1", "z".repeat(24), "z".repeat(25), "", "1a", "A", "a-b", "a_b", "a@b", "a b", "a.b", "../x"];
    for (const name of names) {
      const accepted = FILE_AREA_PATTERN.test(`telegram@${name}`);
      expect(accepted, name).toBe(isAccountName(name));
    }
  });
});

describe("DEFAULT_PANEL_PORT", () => {
  it("is the port the docs and compose file promise", () => {
    expect(DEFAULT_PANEL_PORT).toBe(7801);
  });
});

describe("readFilesConfig", () => {
  it("prefers PONTIX_FILES_DIR, then <PONTIX_DATA_DIR>/files, then ~/.config/pontix/files", () => {
    expect(readFilesConfig({ PONTIX_FILES_DIR: "/srv/f", PONTIX_DATA_DIR: "/data" }, "/home/u").dir).toBe("/srv/f");
    expect(readFilesConfig({ PONTIX_DATA_DIR: "/data" }, "/home/u").dir).toBe("/data/files");
    expect(readFilesConfig({}, "/home/u").dir).toBe("/home/u/.config/pontix/files");
  });
  it("defaults to 50 MiB and 7 days, and reads overrides", () => {
    const defaults = readFilesConfig({}, "/h");
    expect(defaults.maxBytes).toBe(50 * 1024 * 1024);
    expect(defaults.ttlMs).toBe(7 * DAY);
    expect(defaults.maxTotalBytes).toBe(1024 * 1024 * 1024);
    const custom = readFilesConfig(
      { PONTIX_FILES_MAX_BYTES: "1000", PONTIX_FILES_TTL_DAYS: "1", PONTIX_FILES_MAX_TOTAL_BYTES: "5000" },
      "/h",
    );
    expect([custom.maxBytes, custom.ttlMs, custom.maxTotalBytes]).toEqual([1000, DAY, 5000]);
  });
  it.each(["0", "-1", "1.5", "abc"])("refuses a total cap of %j, naming the variable", (value) => {
    expect(() => readFilesConfig({ PONTIX_FILES_MAX_TOTAL_BYTES: value }, "/h")).toThrow(/PONTIX_FILES_MAX_TOTAL_BYTES/);
  });
  it.each(["0", "-1", "1.5", "abc"])("refuses %j, naming the variable", (value) => {
    expect(() => readFilesConfig({ PONTIX_FILES_TTL_DAYS: value }, "/h")).toThrow(/PONTIX_FILES_TTL_DAYS/);
  });
});

describe("readFilesDir and readFilesServing", () => {
  it("reads the directory without looking at the limits", () => {
    const env = { PONTIX_FILES_DIR: "/srv/f", PONTIX_FILES_MAX_BYTES: "nope", PONTIX_FILES_TTL_DAYS: "-3" };
    expect(readFilesDir(env, "/h")).toBe("/srv/f");
    expect(() => readFilesConfig(env, "/h")).toThrow();
  });
  it("serves with the default for every value that is malformed, and the set one when it is not", () => {
    expect(
      readFilesServing({ PONTIX_FILES_TTL_DAYS: "abc", PONTIX_FILES_MAX_BYTES: "x", PONTIX_FILES_MAX_TOTAL_BYTES: "-1" }, "/h"),
    ).toEqual({
      dir: "/h/.config/pontix/files",
      maxBytes: 50 * 1024 * 1024,
      maxTotalBytes: 1024 * 1024 * 1024,
      ttlMs: 7 * DAY,
    });
    expect(readFilesServing({ PONTIX_FILES_MAX_BYTES: "1000", PONTIX_FILES_MAX_TOTAL_BYTES: "5000" }, "/h")).toMatchObject({
      maxBytes: 1000,
      maxTotalBytes: 5000,
    });
    expect(readFilesServing({ PONTIX_FILES_TTL_DAYS: "2" }, "/h").ttlMs).toBe(2 * DAY);
  });
});

describe("parseFileMeta", () => {
  it("reads a well-formed record and refuses the rest", () => {
    const meta = { name: "a", mimeType: "x/y", size: 1, createdAt: 2 };
    expect(parseFileMeta(JSON.stringify(meta))).toEqual(meta);
    expect(parseFileMeta("not json")).toBeUndefined();
    expect(parseFileMeta("null")).toBeUndefined();
    expect(parseFileMeta(JSON.stringify({ ...meta, size: "1" }))).toBeUndefined();
  });

  it("keeps the tool that saved it when it is text, and drops it otherwise", () => {
    const meta = { name: "a", mimeType: "x/y", size: 1, createdAt: 2 };
    expect(parseFileMeta(JSON.stringify({ ...meta, tool: "download_media" }))).toEqual({ ...meta, tool: "download_media" });
    expect(parseFileMeta(JSON.stringify({ ...meta, tool: 3 }))).toEqual(meta);
  });
});

describe("locateStoredFile", () => {
  let dir: string;
  const now = Date.UTC(2026, 11, 9);
  const config = () => ({ dir, ttlMs: 7 * DAY });

  function put(area: string, ref: string, createdAt = now): string {
    const folder = join(dir, area, ref);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "blob"), "bytes");
    writeFileSync(join(folder, "meta.json"), JSON.stringify({ name: "n.txt", mimeType: "text/plain", size: 5, createdAt }));
    return folder;
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pontix-area-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("finds a stored file", () => {
    put("telegram", REF);
    const found = locateStoredFile(config(), "telegram", REF, now);
    expect(found?.blobPath).toBe(join(dir, "telegram", REF, "blob"));
    expect(found?.meta.name).toBe("n.txt");
  });
  it("reports the blob's real size, not the one meta.json claims", () => {
    put("telegram", REF); // meta says 5, blob is 5 bytes
    writeFileSync(join(dir, "telegram", REF, "blob"), "twelve bytes");
    expect(locateStoredFile(config(), "telegram", REF, now)?.blobSize).toBe(12);
  });
  it("refuses malformed names without touching the disk", () => {
    put("telegram", REF);
    for (const [area, ref] of [["..", REF], ["telegram", ".."], ["telegram", REF.toUpperCase()], ["tele/gram", REF], ["telegram", `${REF}/..`]] as const) {
      expect(locateStoredFile(config(), area, ref, now)).toBeUndefined();
    }
  });
  it("is undefined for a file that is not there or is past its retention", () => {
    expect(locateStoredFile(config(), "telegram", REF, now)).toBeUndefined();
    put("telegram", REF, now - 7 * DAY);
    expect(locateStoredFile(config(), "telegram", REF, now)).toBeUndefined();
  });
  it("refuses a symlinked blob, folder or area", () => {
    const outside = mkdtempSync(join(tmpdir(), "pontix-outside-"));
    try {
      writeFileSync(join(outside, "secret"), "s");
      const folder = put("telegram", REF);
      rmSync(join(folder, "blob"));
      symlinkSync(join(outside, "secret"), join(folder, "blob"));
      expect(locateStoredFile(config(), "telegram", REF, now)).toBeUndefined();

      const other = "f".repeat(32);
      put("telegram", other);
      rmSync(join(dir, "telegram", other), { recursive: true });
      symlinkSync(outside, join(dir, "telegram", other));
      expect(locateStoredFile(config(), "telegram", other, now)).toBeUndefined();

      put("gcal", REF);
      rmSync(join(dir, "gcal"), { recursive: true });
      symlinkSync(outside, join(dir, "gcal"));
      expect(locateStoredFile(config(), "gcal", REF, now)).toBeUndefined();
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
  it("refuses a folder whose meta.json is unreadable", () => {
    const folder = put("telegram", REF);
    writeFileSync(join(folder, "meta.json"), "{");
    expect(locateStoredFile(config(), "telegram", REF, now)).toBeUndefined();
  });
});
