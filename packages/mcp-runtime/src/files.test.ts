import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync, utimesSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileTooLargeError, PontixError } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFileStoreHost, filesBaseUrl, refusingFileStore, sanitizeFileName, sweepFiles } from "./files.js";

const DAY = 24 * 60 * 60 * 1000;

describe("sanitizeFileName", () => {
  it.each([
    ["report.pdf", "report.pdf"],
    ["../../etc/passwd", "passwd"],
    ["..\\..\\windows\\system32\\evil.dll", "evil.dll"],
    ["/abs/path/photo.JPG", "photo.JPG"],
    ["bad\u0000na\nme\u007f.txt", "badname.txt"],
    ["‮gnp.exe", "gnp.exe"],
    ["...hidden", "hidden"],
    ["   spaced name.docx  ", "spaced name.docx"],
    ["", "file"],
    ["..", "file"],
    ["///", "file"],
    ["archive.tar.gz", "archive.tar.gz"],
    ["noextension", "noextension"],
  ])("cleans %j to %j", (raw, expected) => {
    expect(sanitizeFileName(raw)).toBe(expected);
  });

  it("keeps an extension only when it is 1 to 8 letters or digits", () => {
    expect(sanitizeFileName("a.123456789")).toBe("a_123456789");
    expect(sanitizeFileName("v1.2 final")).toBe("v1_2 final");
    expect(sanitizeFileName("x.p!f")).toBe("x_p!f");
    expect(sanitizeFileName("x.abcdefgh")).toBe("x.abcdefgh");
  });

  it("caps the stem and keeps a valid extension", () => {
    const name = sanitizeFileName(`${"a".repeat(500)}.mp4`);
    expect(name).toBe(`${"a".repeat(100)}.mp4`);
    expect(sanitizeFileName("é".repeat(300))).toHaveLength(100);
  });
});

describe("filesBaseUrl", () => {
  it("uses the public URL, without a trailing slash", () => {
    expect(filesBaseUrl({ PONTIX_PANEL_PUBLIC_URL: "https://pontix.example.com/" })).toBe("https://pontix.example.com");
  });

  it("falls back to loopback on the panel's default port, or the configured one", () => {
    expect(filesBaseUrl({})).toBe("http://127.0.0.1:7801");
    expect(filesBaseUrl({ PONTIX_PANEL_PORT: "9000" })).toBe("http://127.0.0.1:9000");
    expect(filesBaseUrl({ PONTIX_PANEL_PORT: "nope" })).toBe("http://127.0.0.1:7801");
  });

  it("applies the panel's rules to an invalid public URL", () => {
    expect(() => filesBaseUrl({ PONTIX_PANEL_PUBLIC_URL: "http://pontix.example.com" })).toThrow(/https/);
    expect(() => filesBaseUrl({ PONTIX_PANEL_PUBLIC_URL: "https://x.test/prefix" })).toThrow(/no path/);
  });
});

describe("the disk store", () => {
  let dir: string;
  let clock: number;
  const bytes = (n: number): Uint8Array => new Uint8Array(n).fill(7);

  const host = (env: NodeJS.ProcessEnv = {}, randomRef?: () => string) =>
    createFileStoreHost({
      env: { PONTIX_FILES_DIR: dir, ...env },
      home: "/nonexistent-home",
      now: () => clock,
      ...(randomRef === undefined ? {} : { randomRef }),
    });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pontix-files-"));
    clock = Date.UTC(2026, 11, 9);
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("stores bytes under <area>/<ref>/blob with 0600 files, 0700 folders and a sanitized display name", async () => {
    const stored = await host().forModule("telegram").save({ name: "../../x/Holiday photo.jpg", mimeType: "image/jpeg", bytes: bytes(10) });

    expect(stored.ref).toMatch(/^[0-9a-f]{32}$/);
    expect(stored.name).toBe("Holiday photo.jpg");
    expect(stored.size).toBe(10);
    expect(stored.url).toBe(`http://127.0.0.1:7801/files/telegram/${stored.ref}`);
    expect(stored.expiresAt.getTime()).toBe(clock + 7 * DAY);

    const folder = join(dir, "telegram", stored.ref);
    expect(readdirSync(folder).sort()).toEqual(["blob", "meta.json"]);
    expect(readFileSync(join(folder, "blob"))).toEqual(Buffer.from(bytes(10)));
    expect(JSON.parse(readFileSync(join(folder, "meta.json"), "utf8"))).toEqual({
      name: "Holiday photo.jpg",
      mimeType: "image/jpeg",
      size: 10,
      createdAt: clock,
    });
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "telegram")).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder, "blob")).mode & 0o777).toBe(0o600);
    expect(statSync(join(folder, "meta.json")).mode & 0o777).toBe(0o600);
  });

  it("keeps accounts apart: a named account gets <module>@<account>", async () => {
    const stored = await host().forModule("telegram", "work").save({ name: "a.txt", mimeType: "text/plain", bytes: bytes(1) });
    expect(existsSync(join(dir, "telegram@work", stored.ref, "blob"))).toBe(true);
    expect(stored.url).toBe(`http://127.0.0.1:7801/files/telegram@work/${stored.ref}`);
  });

  it("accepts a stream and counts what actually arrived", async () => {
    async function* chunks(): AsyncGenerator<Uint8Array> {
      yield bytes(3);
      yield bytes(4);
    }
    const stored = await host().forModule("telegram").save({ name: "s.bin", mimeType: "application/octet-stream", bytes: chunks() });
    expect(stored.size).toBe(7);
  });

  it("builds the link from PONTIX_PANEL_PUBLIC_URL", async () => {
    const stored = await host({ PONTIX_PANEL_PUBLIC_URL: "https://pontix.example.com" })
      .forModule("telegram")
      .save({ name: "a.txt", mimeType: "text/plain", bytes: bytes(1) });
    expect(stored.url).toBe(`https://pontix.example.com/files/telegram/${stored.ref}`);
  });

  it("refuses with a message naming the variable when the public URL is invalid, and stores nothing", async () => {
    const store = host({ PONTIX_PANEL_PUBLIC_URL: "ftp://nope" }).forModule("telegram");
    await expect(store.save({ name: "a.txt", mimeType: "text/plain", bytes: bytes(1) })).rejects.toThrow(/PONTIX_PANEL_PUBLIC_URL/);
    expect(existsSync(join(dir, "telegram"))).toBe(false);
  });

  it("refuses with a message naming the variable when a limit is malformed", async () => {
    const store = host({ PONTIX_FILES_MAX_BYTES: "lots" }).forModule("telegram");
    await expect(store.save({ name: "a.txt", mimeType: "text/plain", bytes: bytes(1) })).rejects.toThrow(/PONTIX_FILES_MAX_BYTES/);
  });

  it("gives every file its own ref, and retries a collision", async () => {
    const store = host().forModule("telegram");
    const refs = new Set<string>();
    for (let i = 0; i < 20; i += 1) refs.add((await store.save({ name: "a", mimeType: "text/plain", bytes: bytes(1) })).ref);
    expect(refs.size).toBe(20);

    const sequence = ["a".repeat(32), "a".repeat(32), "b".repeat(32)];
    const colliding = host({}, () => sequence.shift() ?? "c".repeat(32)).forModule("gcal");
    const first = await colliding.save({ name: "a", mimeType: "text/plain", bytes: bytes(1) });
    const second = await colliding.save({ name: "a", mimeType: "text/plain", bytes: bytes(1) });
    expect([first.ref, second.ref]).toEqual(["a".repeat(32), "b".repeat(32)]);
  });

  describe("the size cap", () => {
    it("refuses a declared size over the cap before reading a byte", async () => {
      let read = false;
      async function* chunks(): AsyncGenerator<Uint8Array> {
        read = true;
        yield bytes(1);
      }
      const store = host({ PONTIX_FILES_MAX_BYTES: "10" }).forModule("telegram");
      const attempt = store.save({ name: "big.bin", mimeType: "x/y", bytes: chunks(), size: 11 });
      await expect(attempt).rejects.toBeInstanceOf(FileTooLargeError);
      await expect(attempt).rejects.toMatchObject({ code: "invalid_input", maxBytes: 10 });
      expect(read).toBe(false);
      expect(existsSync(join(dir, "telegram"))).toBe(false);
    });

    it("stops a stream that grows past the cap and deletes the partial file", async () => {
      async function* chunks(): AsyncGenerator<Uint8Array> {
        yield bytes(6);
        yield bytes(6);
        throw new Error("must not be pulled again");
      }
      const store = host({ PONTIX_FILES_MAX_BYTES: "10" }).forModule("telegram");
      // The source understated its size, so only the stream can catch it.
      await expect(store.save({ name: "big.bin", mimeType: "x/y", bytes: chunks(), size: 5 })).rejects.toBeInstanceOf(FileTooLargeError);
      expect(readdirSync(join(dir, "telegram"))).toEqual([]);
    });

    it("accepts exactly the cap", async () => {
      const stored = await host({ PONTIX_FILES_MAX_BYTES: "10" }).forModule("telegram").save({ name: "a", mimeType: "x/y", bytes: bytes(10), size: 10 });
      expect(stored.size).toBe(10);
    });

    it("removes the partial when the source fails mid-stream", async () => {
      async function* chunks(): AsyncGenerator<Uint8Array> {
        yield bytes(3);
        throw new Error("connection reset");
      }
      await expect(host().forModule("telegram").save({ name: "a", mimeType: "x/y", bytes: chunks() })).rejects.toThrow("connection reset");
      expect(readdirSync(join(dir, "telegram"))).toEqual([]);
    });
  });

  describe("retention", () => {
    it("deletes what is past the TTL on the next save, and keeps what is not", async () => {
      const store = host({ PONTIX_FILES_TTL_DAYS: "2" }).forModule("telegram");
      const old = await store.save({ name: "old", mimeType: "x/y", bytes: bytes(1) });
      clock += DAY;
      const recent = await store.save({ name: "recent", mimeType: "x/y", bytes: bytes(1) });
      clock += DAY + 1000;
      const fresh = await store.save({ name: "fresh", mimeType: "x/y", bytes: bytes(1) });

      const left = readdirSync(join(dir, "telegram"));
      expect(left).not.toContain(old.ref);
      expect(left).toContain(recent.ref);
      expect(left).toContain(fresh.ref);
    });

    it("sweeps on demand, and leaves anything that is not one of its own folders", async () => {
      const store = host().forModule("telegram");
      const old = await store.save({ name: "old", mimeType: "x/y", bytes: bytes(1) });
      mkdirSync(join(dir, "uploads"), { recursive: true });
      writeFileSync(join(dir, "uploads", "keep.txt"), "mine");
      mkdirSync(join(dir, "telegram", "not-a-ref"));
      clock += 8 * DAY;

      await host().sweep();

      expect(existsSync(join(dir, "telegram", old.ref))).toBe(false);
      expect(existsSync(join(dir, "uploads", "keep.txt"))).toBe(true);
      expect(existsSync(join(dir, "telegram", "not-a-ref"))).toBe(true);
    });

    it("ages a folder with no readable meta.json by its mtime", async () => {
      const ref = "f".repeat(32);
      mkdirSync(join(dir, "telegram", ref), { recursive: true });
      writeFileSync(join(dir, "telegram", ref, "blob.part"), "half");
      const long = new Date(clock - 30 * DAY);
      utimesSync(join(dir, "telegram", ref), long, long);

      await sweepFiles({ dir, ttlMs: 7 * DAY }, clock);

      expect(existsSync(join(dir, "telegram", ref))).toBe(false);
    });

    it("does nothing when the directory does not exist yet", async () => {
      await expect(sweepFiles({ dir: join(dir, "absent"), ttlMs: DAY }, clock)).resolves.toBeUndefined();
    });
  });

  it("defaults to <PONTIX_DATA_DIR>/files when the files directory is not named", async () => {
    const stored = await createFileStoreHost({ env: { PONTIX_DATA_DIR: dir }, home: "/nonexistent-home", now: () => clock })
      .forModule("telegram")
      .save({ name: "a", mimeType: "x/y", bytes: bytes(1) });
    expect(existsSync(join(dir, "files", "telegram", stored.ref, "blob"))).toBe(true);
  });
});

describe("refusingFileStore", () => {
  it("says it is not supported rather than failing obscurely", async () => {
    const attempt = refusingFileStore.save({ name: "a", mimeType: "x/y", bytes: new Uint8Array(1) });
    await expect(attempt).rejects.toBeInstanceOf(PontixError);
    await expect(attempt).rejects.toMatchObject({ code: "not_supported" });
  });
});
