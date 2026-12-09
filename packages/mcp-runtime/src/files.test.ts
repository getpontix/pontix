import { chmodSync, existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync, utimesSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStoreFullError, FileTooLargeError, PontixError } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLAIM_FOLDER_ATTEMPTS, SWEEP_INTERVAL_MS, createFileStoreHost, filesBaseUrl, refusingFileStore, sanitizeFileName, sweepFiles } from "./files.js";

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

  const host = (env: NodeJS.ProcessEnv = {}, randomRef?: () => string, makeDir?: typeof mkdir) =>
    createFileStoreHost({
      env: { PONTIX_FILES_DIR: dir, ...env },
      home: "/nonexistent-home",
      now: () => clock,
      ...(randomRef === undefined ? {} : { randomRef }),
      ...(makeDir === undefined ? {} : { makeDir }),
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

  it("reports a malformed setting as invalid_input, never as not_supported", async () => {
    const save = (env: NodeJS.ProcessEnv) =>
      host(env).forModule("telegram").save({ name: "a", mimeType: "x/y", bytes: bytes(1) });
    for (const env of [
      { PONTIX_FILES_MAX_BYTES: "lots" },
      { PONTIX_FILES_TTL_DAYS: "0" },
      { PONTIX_PANEL_PUBLIC_URL: "ftp://nope" },
    ]) {
      const error = await save(env).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(PontixError);
      expect(error).toMatchObject({ code: "invalid_input" });
    }
  });

  it("reports an invalid connector id as invalid_input", async () => {
    const attempt = host().forModule("../x").save({ name: "a", mimeType: "x/y", bytes: bytes(1) });
    await expect(attempt).rejects.toMatchObject({ name: "PontixError", code: "invalid_input" });
  });

  it("reports a root it cannot prepare as a typed error", async () => {
    const blocker = join(dir, "not-a-directory");
    writeFileSync(blocker, "x");
    const attempt = host({ PONTIX_FILES_DIR: join(blocker, "files") })
      .forModule("telegram")
      .save({ name: "a", mimeType: "x/y", bytes: bytes(1) });
    await expect(attempt).rejects.toBeInstanceOf(PontixError);
    await expect(attempt).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("keeps the mode of a root that already exists, and makes a new one private", async () => {
    const root = join(dir, "operator-root");
    mkdirSync(root);
    chmodSync(root, 0o755);
    const store = host({ PONTIX_FILES_DIR: root }).forModule("telegram");
    await store.save({ name: "a", mimeType: "x/y", bytes: bytes(1) });
    await store.save({ name: "b", mimeType: "x/y", bytes: bytes(1) });
    expect(statSync(root).mode & 0o777).toBe(0o755);

    await host({ PONTIX_FILES_DIR: join(dir, "fresh") }).forModule("telegram").save({ name: "a", mimeType: "x/y", bytes: bytes(1) });
    expect(statSync(join(dir, "fresh")).mode & 0o777).toBe(0o700);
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

  describe("releasing the source", () => {
    const spied = () => {
      const returned = vi.fn(async () => ({ done: true as const, value: undefined }));
      const source: AsyncIterable<Uint8Array> = {
        [Symbol.asyncIterator]: () => ({ next: async () => ({ done: false as const, value: bytes(1) }), return: returned }),
      };
      return { source, returned };
    };
    const input = (source: AsyncIterable<Uint8Array>, size?: number) => ({
      name: "a",
      mimeType: "x/y",
      bytes: source,
      ...(size === undefined ? {} : { size }),
    });

    it("closes it once when the declared size is over the cap", async () => {
      const { source, returned } = spied();
      await expect(host({ PONTIX_FILES_MAX_BYTES: "10" }).forModule("telegram").save(input(source, 11))).rejects.toBeInstanceOf(FileTooLargeError);
      expect(returned).toHaveBeenCalledTimes(1);
    });

    it("closes it once when the settings are invalid", async () => {
      const { source, returned } = spied();
      await expect(host({ PONTIX_FILES_MAX_BYTES: "lots" }).forModule("telegram").save(input(source))).rejects.toMatchObject({ code: "invalid_input" });
      expect(returned).toHaveBeenCalledTimes(1);
    });

    it("closes it once when the area is invalid", async () => {
      const { source, returned } = spied();
      await expect(host().forModule("../x").save(input(source))).rejects.toMatchObject({ code: "invalid_input" });
      expect(returned).toHaveBeenCalledTimes(1);
    });

    it("closes it once when the stream outgrows the cap, and ignores a failing return()", async () => {
      const { source, returned } = spied();
      returned.mockRejectedValue(new Error("boom"));
      await expect(host({ PONTIX_FILES_MAX_BYTES: "3" }).forModule("telegram").save(input(source))).rejects.toBeInstanceOf(FileTooLargeError);
      expect(returned).toHaveBeenCalledTimes(1);
    });

    it("does not close a source that was read to its end", async () => {
      const returned = vi.fn();
      let sent = false;
      const source: AsyncIterable<Uint8Array> = {
        [Symbol.asyncIterator]: () => ({
          next: async () => (sent ? { done: true as const, value: undefined } : ((sent = true), { done: false as const, value: bytes(2) })),
          return: returned,
        }),
      };
      await host().forModule("telegram").save(input(source));
      expect(returned).not.toHaveBeenCalled();
    });
  });

  it("reports a refused directory inside an existing area as invalid_input", async () => {
    // Injected rather than a chmod'ed folder, which a root user can write into anyway.
    const denied = (async () => {
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    }) as unknown as typeof mkdir;
    const attempt = host({}, undefined, denied).forModule("telegram").save({ name: "a", mimeType: "x/y", bytes: bytes(1) });
    await expect(attempt).rejects.toBeInstanceOf(PontixError);
    await expect(attempt).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("reports a refused ref folder (not only the area) as invalid_input", async () => {
    let calls = 0;
    const denied = (async (...args: Parameters<typeof mkdir>) => {
      calls += 1;
      if (calls === 1) return mkdir(...args);
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    }) as unknown as typeof mkdir;
    const attempt = host({}, undefined, denied).forModule("telegram").save({ name: "a", mimeType: "x/y", bytes: bytes(1) });
    await expect(attempt).rejects.toMatchObject({ code: "invalid_input" });
  });

  it(`reports ${CLAIM_FOLDER_ATTEMPTS} collisions in a row as upstream_unavailable, keeping nothing`, async () => {
    const store = host({}, () => "a".repeat(32)).forModule("gcal");
    await store.save({ name: "a", mimeType: "x/y", bytes: bytes(1) });
    await expect(store.save({ name: "a", mimeType: "x/y", bytes: bytes(1) })).rejects.toMatchObject({ code: "upstream_unavailable" });
  });

  describe("the total quota", () => {
    const FULL = { PONTIX_FILES_MAX_TOTAL_BYTES: "10" };
    const put = (store: ReturnType<ReturnType<typeof host>["forModule"]>, n: number, size?: number) =>
      store.save({ name: "a", mimeType: "x/y", bytes: bytes(n), ...(size === undefined ? {} : { size }) });

    it("refuses a save that would pass the cap, naming the variable, and keeps nothing of it", async () => {
      const store = host(FULL).forModule("telegram");
      await put(store, 8, 8);
      const attempt = put(store, 3, 3);
      await expect(attempt).rejects.toBeInstanceOf(FileStoreFullError);
      await expect(attempt).rejects.toMatchObject({ code: "invalid_input", maxTotalBytes: 10 });
      await expect(attempt).rejects.toThrow(/PONTIX_FILES_MAX_TOTAL_BYTES/);
      expect(readdirSync(join(dir, "telegram"))).toHaveLength(1);
    });

    it("counts files already on disk when the process starts", async () => {
      await put(host(FULL).forModule("telegram"), 8, 8);
      await expect(put(host(FULL).forModule("gcal"), 3, 3)).rejects.toBeInstanceOf(FileStoreFullError);
    });

    it("counts the room a sweep made even while another save is still writing", async () => {
      const store = host(FULL).forModule("telegram");
      await put(store, 6, 6);
      clock += 8 * DAY;
      // A save that has started writing and is held open: a recount cannot run
      // until it ends, so the freed space must be taken off directly.
      let finish = (): void => {};
      const held = new Promise<void>((resolve) => (finish = resolve));
      async function* slow(): AsyncGenerator<Uint8Array> {
        yield bytes(2);
        await held;
      }
      const writing = store.save({ name: "slow", mimeType: "x/y", bytes: slow() });
      await new Promise((resolve) => setTimeout(resolve, 20));

      // 6 old + 2 in flight + 6 new = 14 > 10, but the old 6 expired. The sweep
      // must not take the folder still being written, which has no meta.json.
      const stored = await put(store, 6, 6);
      expect(stored.size).toBe(6);
      finish();
      await expect(writing).resolves.toMatchObject({ size: 2 });
    });

    it("sweeps expired files first, and saves when that made room", async () => {
      const store = host(FULL).forModule("telegram");
      const old = await put(store, 8, 8);
      clock += 8 * DAY;
      const stored = await put(store, 8, 8);
      expect(stored.size).toBe(8);
      expect(existsSync(join(dir, "telegram", old.ref))).toBe(false);
    });

    it("refuses once the store is full even when the size is unknown", async () => {
      const store = host({ PONTIX_FILES_MAX_TOTAL_BYTES: "8" }).forModule("telegram");
      await put(store, 8);
      await expect(put(store, 1)).rejects.toBeInstanceOf(FileStoreFullError);
    });

    it("stops a stream that takes the store past the cap and removes the partial file", async () => {
      async function* chunks(): AsyncGenerator<Uint8Array> {
        yield bytes(6);
        yield bytes(6);
        throw new Error("must not be pulled again");
      }
      const store = host({ PONTIX_FILES_MAX_TOTAL_BYTES: "10", PONTIX_FILES_MAX_BYTES: "100" }).forModule("telegram");
      await expect(store.save({ name: "s", mimeType: "x/y", bytes: chunks() })).rejects.toBeInstanceOf(FileStoreFullError);
      expect(readdirSync(join(dir, "telegram"))).toEqual([]);
      // The partial was given back: a file that fits still does.
      await expect(put(store, 10, 10)).resolves.toMatchObject({ size: 10 });
    });

    it("reports a malformed total cap as invalid_input naming the variable", async () => {
      const attempt = put(host({ PONTIX_FILES_MAX_TOTAL_BYTES: "lots" }).forModule("telegram"), 1);
      await expect(attempt).rejects.toMatchObject({ code: "invalid_input" });
      await expect(attempt).rejects.toThrow(/PONTIX_FILES_MAX_TOTAL_BYTES/);
    });
  });

  describe("retention", () => {
    it("deletes what is past the TTL on a save after the sweep interval, and keeps what is not", async () => {
      const store = host({ PONTIX_FILES_TTL_DAYS: "2" }).forModule("telegram");
      const old = await store.save({ name: "old", mimeType: "x/y", bytes: bytes(1) });
      clock += DAY;
      const recent = await store.save({ name: "recent", mimeType: "x/y", bytes: bytes(1) });
      clock += DAY + 1000;
      const fresh = await store.save({ name: "fresh", mimeType: "x/y", bytes: bytes(1) });

      // The sweep runs beside the save, so wait for it rather than assume it is done.
      await vi.waitFor(() => expect(readdirSync(join(dir, "telegram"))).not.toContain(old.ref));
      const left = readdirSync(join(dir, "telegram"));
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

    it("never takes a folder a save is still writing, whatever its age", async () => {
      const folder = join(dir, "telegram", "b".repeat(32));
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "blob.part"), "xx");
      await expect(sweepFiles({ dir, ttlMs: DAY }, clock + 30 * DAY, new Set([folder]))).resolves.toBe(0);
      expect(existsSync(folder)).toBe(true);
    });

    it("does nothing when the directory does not exist yet", async () => {
      await expect(sweepFiles({ dir: join(dir, "absent"), ttlMs: DAY }, clock)).resolves.toBe(0);
    });
  });

  describe("the retention sweep on save", () => {
    const warnings: string[] = [];
    const sweeping = (sweeper: (config: { dir: string; ttlMs: number }, now: number, busy: ReadonlySet<string>) => Promise<number | void>) =>
      createFileStoreHost({
        env: { PONTIX_FILES_DIR: dir },
        home: "/nonexistent-home",
        now: () => clock,
        warn: (message) => warnings.push(message),
        sweeper,
      });
    const put = (store: { save: (input: { name: string; mimeType: string; bytes: Uint8Array }) => Promise<unknown> }) =>
      store.save({ name: "a", mimeType: "x/y", bytes: bytes(1) });
    beforeEach(() => {
      warnings.length = 0;
    });

    it("sweeps once per interval, not once per save", async () => {
      let sweeps = 0;
      const store = sweeping(async () => {
        sweeps += 1;
      }).forModule("telegram");
      await put(store);
      await put(store);
      expect(sweeps).toBe(1);

      clock += SWEEP_INTERVAL_MS - 1;
      await put(store);
      expect(sweeps).toBe(1);

      clock += 1;
      await put(store);
      expect(sweeps).toBe(2);
    });

    it("counts the start sweep toward the interval", async () => {
      let sweeps = 0;
      const host2 = sweeping(async () => {
        sweeps += 1;
      });
      await host2.sweep();
      await put(host2.forModule("telegram"));
      expect(sweeps).toBe(1);
    });

    it("does not make a save wait for a slow sweep", async () => {
      const store = sweeping(() => new Promise<void>(() => undefined)).forModule("telegram");
      const stored = await put(store);
      expect(stored).toMatchObject({ size: 1 });
      await put(store);
    });

    it("logs a failing sweep instead of throwing, and still saves", async () => {
      const store = sweeping(() => Promise.reject(new Error("disk said no"))).forModule("telegram");
      await expect(put(store)).resolves.toMatchObject({ size: 1 });
      await new Promise<void>((done) => setTimeout(done, 10));
      expect(warnings).toEqual(["file retention sweep failed"]);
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
