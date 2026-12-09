import { describe, expect, it } from "vitest";
import type { UploadOutcome } from "./api.js";
import type { FilesAnswer } from "./contract.js";
import { createFilesController, planUpload, refusalKey, uploadMessage, type FilesDeps, type FilesState } from "./files-controller.js";
import { emptyState, stringsFor } from "./state.js";

const t = stringsFor(emptyState("en"));
const REF = "0123456789abcdef0123456789abcdef";

function listing(tag: string): FilesAnswer {
  return { dir: tag, maxBytes: 100, maxTotalBytes: 1000, usedBytes: 0, ttlMs: 1, files: [] };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function setup(over: Partial<FilesDeps> = {}) {
  const state: FilesState = { files: null, filesFailed: false, filesArea: "", filesUploading: false, token: "tok" };
  const toasts: string[] = [];
  const log = { redraws: 0, uploads: [] as string[], removes: [] as string[] };
  const deps: FilesDeps = {
    state,
    t: () => t,
    load: async () => listing("fresh"),
    upload: async (area) => {
      log.uploads.push(area);
      return { ok: true, file: { area, ref: REF, name: "cv.pdf", mimeType: "application/pdf", size: 5, createdAt: 1 } } as UploadOutcome;
    },
    remove: async (area, _kind, ref) => {
      log.removes.push(`${area}/${ref}`);
      return true;
    },
    confirm: () => true,
    toast: (message) => toasts.push(message),
    redraw: () => (log.redraws += 1),
    ...over,
  };
  return { state, toasts, log, controller: createFilesController(deps) };
}

const file = (size: number): File => new File([new Uint8Array(size)], "cv.pdf");

describe("planUpload", () => {
  it("asks to pick first when there is no area or no file", () => {
    expect(planUpload("", file(1), 100)).toEqual({ action: "pick_first" });
    expect(planUpload("gcal", undefined, 100)).toEqual({ action: "pick_first" });
  });
  it("refuses a file over the cap here, and allows one at the cap", () => {
    expect(planUpload("gcal", file(101), 100)).toEqual({ action: "too_large", max: 100 });
    expect(planUpload("gcal", file(100), 100)).toEqual({ action: "send" });
  });
  it("leaves the cap to the server while it is not known", () => {
    expect(planUpload("gcal", file(10_000), undefined)).toEqual({ action: "send" });
  });
});

describe("what an outcome says", () => {
  it("maps every server reason to its words, and anything else to a plain failure", () => {
    expect(refusalKey("store_full")).toBe("filesStoreFull");
    expect(refusalKey("empty_file")).toBe("filesEmptyFile");
    expect(refusalKey("unknown_area")).toBe("filesUnknownArea");
    expect(refusalKey("file_too_large")).toBe("filesTooLarge");
    expect(refusalKey("bad_response")).toBe("filesUploadUnclear");
    for (const other of ["network", "502", "csrf_check_failed", ""]) expect(refusalKey(other), other).toBe("filesUploadFailed");
  });

  it("names the file on success, the cap on a too-large refusal, and never prints undefined", () => {
    const ok = { ok: true, file: { name: "cv.pdf" } } as UploadOutcome;
    expect(uploadMessage(t, ok, 100)).toContain("cv.pdf");
    expect(uploadMessage(t, { ok: false, error: "file_too_large" }, 2048)).toContain("2 KiB");
    expect(uploadMessage(t, { ok: false, error: "bad_response" }, undefined)).toBe(t.filesUploadUnclear);
    for (const code of ["en", "es"] as const) {
      expect(uploadMessage(stringsFor(emptyState(code)),{ ok: false, error: "bad_response" }, 1)).not.toContain("undefined");
    }
  });
});

describe("uploading", () => {
  it("reminds to pick a file and sends nothing", async () => {
    const { controller, toasts, log, state } = setup();
    await controller.upload("gcal", undefined);
    expect(toasts).toEqual([t.filesPickFirst]);
    expect(log.uploads).toEqual([]);
    expect(state.filesUploading).toBe(false);
  });

  it("refuses an over-cap file on the spot, naming the cap", async () => {
    const { controller, toasts, log, state } = setup();
    state.files = listing("x");
    await controller.upload("gcal", file(101));
    expect(toasts[0]).toContain("100 B");
    expect(log.uploads).toEqual([]);
  });

  it("sends, says so, refreshes, and leaves the form usable", async () => {
    const { controller, toasts, log, state } = setup();
    await controller.upload("gcal", file(5));
    expect(log.uploads).toEqual(["gcal"]);
    expect(toasts[0]).toContain("cv.pdf");
    expect(state.filesUploading).toBe(false);
    expect(state.filesArea).toBe("gcal");
    expect(state.files?.dir).toBe("fresh");
  });

  it("resets the uploading flag when the request throws, and shows a failure", async () => {
    const { controller, toasts, state } = setup({
      upload: async () => {
        throw new Error("boom");
      },
    });
    await controller.upload("gcal", file(5));
    expect(state.filesUploading).toBe(false);
    expect(toasts[0]).toBe(t.filesUploadFailed);
  });

  it("resets the flag after a refusal and words the reason", async () => {
    const { controller, toasts, state } = setup({ upload: async () => ({ ok: false, error: "store_full" }) });
    await controller.upload("gcal", file(5));
    expect(state.filesUploading).toBe(false);
    expect(toasts[0]).toBe(t.filesStoreFull);
  });
});

describe("deleting", () => {
  it("does nothing when the owner does not confirm", async () => {
    const { controller, log, toasts } = setup({ confirm: () => false });
    await controller.remove("gcal", "upload", REF, "cv.pdf");
    expect(log.removes).toEqual([]);
    expect(toasts).toEqual([]);
  });
  it("says whether it worked, then refreshes", async () => {
    const ok = setup();
    await ok.controller.remove("gcal", "upload", REF, "cv.pdf");
    expect(ok.toasts).toEqual([t.filesDeleted]);
    expect(ok.state.files?.dir).toBe("fresh");
    const bad = setup({ remove: async () => false });
    await bad.controller.remove("gcal", "upload", REF, "cv.pdf");
    expect(bad.toasts).toEqual([t.filesDeleteFailed]);
  });
});

describe("an action in flight when the session ends", () => {
  it("shows no toast and does not refresh after an upload that finishes post sign-out", async () => {
    const slow = deferred<UploadOutcome>();
    let loads = 0;
    const { controller, toasts, state } = setup({
      upload: () => slow.promise,
      load: async () => {
        loads += 1;
        return listing("x");
      },
    });
    const pending = controller.upload("gcal", file(5));
    controller.reset();
    slow.resolve({ ok: true, file: { name: "cv.pdf" } } as UploadOutcome);
    await pending;
    expect(toasts).toEqual([]);
    expect(loads).toBe(0);
    expect(state.files).toBeNull();
  });

  it("does the same for a delete", async () => {
    const slow = deferred<boolean>();
    let loads = 0;
    const { controller, toasts } = setup({
      remove: () => slow.promise,
      load: async () => {
        loads += 1;
        return listing("x");
      },
    });
    const pending = controller.remove("gcal", "upload", REF, "cv.pdf");
    controller.reset();
    slow.resolve(true);
    await pending;
    expect(toasts).toEqual([]);
    expect(loads).toBe(0);
  });
});

describe("a late listing", () => {
  it("never overwrites state after a reset (sign-out)", async () => {
    const slow = deferred<FilesAnswer | null>();
    const { controller, state } = setup({ load: () => slow.promise });
    const pending = controller.refresh();
    controller.reset();
    slow.resolve(listing("belongs to the signed-out session"));
    await pending;
    expect(state.files).toBeNull();
    expect(state.filesFailed).toBe(false);
  });

  it("never lets an older listing overwrite a newer one that arrived first", async () => {
    const first = deferred<FilesAnswer | null>();
    const second = deferred<FilesAnswer | null>();
    const queue = [first, second];
    const { controller, state } = setup({ load: () => (queue.shift() as typeof first).promise });
    const older = controller.refresh();
    const newer = controller.refresh();
    second.resolve(listing("newer"));
    await newer;
    first.resolve(listing("older"));
    await older;
    expect(state.files?.dir).toBe("newer");
  });

  it("marks a failed read, and clears it on the next good one", async () => {
    const answers: (FilesAnswer | null)[] = [null, listing("ok")];
    const { controller, state } = setup({ load: async () => answers.shift() ?? null });
    await controller.refresh();
    expect(state.filesFailed).toBe(true);
    await controller.refresh();
    expect(state.filesFailed).toBe(false);
  });
});
