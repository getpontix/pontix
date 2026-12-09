import { createReadStream, existsSync, mkdirSync, rmSync, utimesSync, writeFileSync, type ReadStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStoreFullError, PontixError } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFileStoreHost, measureFiles, refusingFileStore, sweepFiles } from "./files.js";

const DAY = 24 * 60 * 60 * 1000;
const REF = "0123456789abcdef0123456789abcdef";

async function drain(bytes: AsyncIterable<Uint8Array>): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of bytes) parts.push(Buffer.from(part));
  return Buffer.concat(parts).toString("utf8");
}

describe("what the owner uploaded, as a connector reads it", () => {
  let dir: string;
  let clock: number;

  const host = (env: NodeJS.ProcessEnv = {}) =>
    createFileStoreHost({ env: { PONTIX_FILES_DIR: dir, ...env }, home: "/nonexistent-home", now: () => clock });

  /** What the panel's upload route leaves behind: `<area>/uploads/<ref>/{blob,meta.json}`. */
  function upload(area: string, ref: string, content: string, name = "cv.pdf", createdAt = clock): void {
    const folder = join(dir, area, "uploads", ref);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "blob"), content);
    writeFileSync(join(folder, "meta.json"), JSON.stringify({ name, mimeType: "application/pdf", size: content.length, createdAt }));
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pontix-uploads-"));
    clock = Date.UTC(2026, 11, 9);
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("does not list an interrupted upload, which open would refuse", async () => {
    upload("telegram", REF, "whole", "cv.pdf");
    const stale = "b".repeat(32);
    const folder = join(dir, "telegram", "uploads", stale);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "blob.part"), "half");
    utimesSync(folder, (clock - DAY) / 1000, (clock - DAY) / 1000);
    utimesSync(join(folder, "blob.part"), (clock - DAY) / 1000, (clock - DAY) / 1000);
    const listed = await host().forModule("telegram").list();
    expect(listed.map((file) => file.ref)).toEqual([REF]);
  });

  it("lists this area's uploads and streams one back", async () => {
    upload("telegram", REF, "hello cv");
    const store = host().forModule("telegram");

    const listed = await store.list();
    expect(listed).toEqual([{ ref: REF, name: "cv.pdf", mimeType: "application/pdf", size: 8, uploadedAt: new Date(clock) }]);

    const opened = await store.open(REF);
    expect(opened.file).toEqual(listed[0]);
    expect(await drain(opened.bytes)).toBe("hello cv");
  });

  it("sees nothing of another connector's or another account's area", async () => {
    upload("gcal", REF, "not yours");
    upload("telegram@work", REF, "not yours either");
    const store = host().forModule("telegram");

    expect(await store.list()).toEqual([]);
    await expect(store.open(REF)).rejects.toMatchObject({ name: "PontixError", code: "invalid_input" });
    expect(await host().forModule("telegram", "work").list()).toHaveLength(1);
  });

  it("does not list what the connector saved itself", async () => {
    const store = host().forModule("telegram");
    await store.save({ name: "a.txt", mimeType: "text/plain", bytes: new Uint8Array(3) });
    expect(await store.list()).toEqual([]);
  });

  it("refuses a ref that is malformed, unknown or a stored file's, with invalid_input", async () => {
    const store = host().forModule("telegram");
    const saved = await store.save({ name: "a.txt", mimeType: "text/plain", bytes: new Uint8Array(3) });
    for (const ref of ["", "..", "../x", "nope", REF, saved.ref, REF.toUpperCase()]) {
      await expect(store.open(ref), ref).rejects.toMatchObject({ code: "invalid_input" });
    }
  });

  it("says invalid_input, naming the variable, when the file settings are malformed", async () => {
    const store = host({ PONTIX_FILES_TTL_DAYS: "abc" }).forModule("telegram");
    await expect(store.list()).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("PONTIX_FILES_TTL_DAYS") });
  });

  it("reports a file deleted while it was being read as invalid_input, not a raw error", async () => {
    upload("telegram", REF, "x".repeat(1000));
    const { bytes } = await host().forModule("telegram").open(REF);
    rmSync(join(dir, "telegram", "uploads", REF), { recursive: true });
    await expect(drain(bytes)).rejects.toMatchObject({ name: "PontixError", code: "invalid_input" });
  });

  it("stops reading, and lets go of the file, when the reader returns early", async () => {
    upload("telegram", REF, "x".repeat(10_000));
    const { bytes } = await host().forModule("telegram").open(REF);
    const iterator = bytes[Symbol.asyncIterator]();
    await iterator.next();
    await expect(iterator.return?.()).resolves.toMatchObject({ done: true });
  });

  it("destroys the read stream when the reader returns early, so no descriptor is left open", async () => {
    upload("telegram", REF, "x".repeat(300_000));
    let opened: ReadStream | undefined;
    const watched = createFileStoreHost({
      env: { PONTIX_FILES_DIR: dir },
      home: "/nonexistent-home",
      now: () => clock,
      openRead: (path) => {
        opened = createReadStream(path, { highWaterMark: 1024 });
        return opened;
      },
    });
    const { bytes } = await watched.forModule("telegram").open(REF);
    const iterator = bytes[Symbol.asyncIterator]();
    await iterator.next();
    expect(opened?.destroyed).toBe(false);
    await iterator.return?.();
    expect(opened?.destroyed).toBe(true);
  });

  describe("beside the retention and the quota", () => {
    it("never sweeps an upload, however old, while an old saved file goes", async () => {
      const store = host().forModule("telegram");
      const saved = await store.save({ name: "old", mimeType: "x/y", bytes: new Uint8Array(1) });
      upload("telegram", REF, "keep me", "cv.pdf", clock - 365 * DAY);
      clock += 30 * DAY;

      await host().sweep();

      expect(existsSync(join(dir, "telegram", saved.ref))).toBe(false);
      expect(existsSync(join(dir, "telegram", "uploads", REF, "blob"))).toBe(true);
      expect(await store.list()).toHaveLength(1);
    });

    it("never touches an upload when sweeping directly", async () => {
      upload("telegram", REF, "keep me", "cv.pdf", clock - 365 * DAY);
      await expect(sweepFiles({ dir, ttlMs: DAY }, clock + 30 * DAY)).resolves.toBe(0);
      expect(existsSync(join(dir, "telegram", "uploads", REF, "blob"))).toBe(true);
    });

    describe("an interrupted upload", () => {
      const folder = () => join(dir, "telegram", "uploads", REF);
      const leave = (touchedAt: number, files: Record<string, string> = { "blob.part": "halfway" }): void => {
        mkdirSync(folder(), { recursive: true });
        for (const [name, content] of Object.entries(files)) {
          writeFileSync(join(folder(), name), content);
          utimesSync(join(folder(), name), touchedAt / 1000, touchedAt / 1000);
        }
        utimesSync(folder(), touchedAt / 1000, touchedAt / 1000);
      };

      it("is removed by the sweep once it has sat past the grace period, and its bytes stop counting", async () => {
        leave(clock - 2 * 60 * 60 * 1000);
        expect(await measureFiles(dir)).toBe(7);
        await expect(sweepFiles({ dir, ttlMs: 7 * DAY }, clock)).resolves.toBe(7);
        expect(existsSync(folder())).toBe(false);
        expect(await measureFiles(dir)).toBe(0);
      });

      it("is left alone inside the grace period, and when this process is still writing it", async () => {
        leave(clock - 5 * 60 * 1000);
        await expect(sweepFiles({ dir, ttlMs: 7 * DAY }, clock)).resolves.toBe(0);
        expect(existsSync(folder())).toBe(true);

        leave(clock - 2 * 60 * 60 * 1000);
        await expect(sweepFiles({ dir, ttlMs: 7 * DAY }, clock, new Set([folder()]))).resolves.toBe(0);
        expect(existsSync(folder())).toBe(true);
      });

      it("never takes a whole upload, however old", async () => {
        upload("telegram", REF, "complete", "cv.pdf", clock - 365 * DAY);
        await expect(sweepFiles({ dir, ttlMs: DAY }, clock + 30 * DAY)).resolves.toBe(0);
        expect(existsSync(join(folder(), "blob"))).toBe(true);
      });

      it("is cleared by the host's own sweep too, freeing the room a save needed", async () => {
        leave(clock - 2 * 60 * 60 * 1000, { "blob.part": "x".repeat(600) });
        const store = host({ PONTIX_FILES_MAX_TOTAL_BYTES: "1000" }).forModule("gcal");
        // 600 held by the orphan: a save of 900 only fits once the sweep it triggers removes it.
        await expect(store.save({ name: "a", mimeType: "x/y", bytes: new Uint8Array(900), size: 900 })).resolves.toMatchObject({ size: 900 });
        expect(existsSync(folder())).toBe(false);
      });
    });

    it("counts uploads toward the total, so a save that would pass the cap is refused", async () => {
      upload("telegram", REF, "x".repeat(600));
      const store = host({ PONTIX_FILES_MAX_TOTAL_BYTES: "1000" }).forModule("gcal");
      await expect(store.save({ name: "a", mimeType: "x/y", bytes: new Uint8Array(900) })).rejects.toBeInstanceOf(FileStoreFullError);
    });
  });
});

describe("refusingFileStore reads", () => {
  it("refuses list and open with not_supported", async () => {
    await expect(refusingFileStore.list()).rejects.toBeInstanceOf(PontixError);
    await expect(refusingFileStore.list()).rejects.toMatchObject({ code: "not_supported" });
    await expect(refusingFileStore.open(REF)).rejects.toMatchObject({ code: "not_supported" });
  });
});
