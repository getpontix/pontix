import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteFile, loadFiles, uploadFile } from "./api.js";
import { bytes, stamp } from "./format.js";

/** The page's file requests, against a stub `fetch`. */
const REF = "0123456789abcdef0123456789abcdef";

interface Call {
  readonly path: string;
  readonly init: RequestInit | undefined;
}

function serve(status: number, body: unknown = {}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
    calls.push({ path, init });
    return Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loadFiles", () => {
  it("returns what the panel answered, from the one route", async () => {
    const calls = serve(200, { dir: "/data/files", files: [] });
    expect(await loadFiles()).toEqual({ dir: "/data/files", files: [] });
    expect(calls.map((call) => call.path)).toEqual(["/api/files"]);
  });

  it("is null without a session and on a failure, never an exception", async () => {
    serve(401);
    expect(await loadFiles()).toBeNull();
    serve(500);
    expect(await loadFiles()).toBeNull();
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    expect(await loadFiles()).toBeNull();
  });
});

describe("uploadFile", () => {
  const file = new File(["hello"], "My CV (final).pdf", { type: "application/pdf" });

  it("sends the file itself as the body, with the CSRF header and the name percent-encoded", async () => {
    const calls = serve(201, { area: "gcal@work", ref: REF, name: "My CV (final).pdf", size: 5 });

    const outcome = await uploadFile("gcal@work", file, "token-1");

    expect(outcome).toMatchObject({ ok: true, file: { ref: REF } });
    // The account's @ stays as it is: it is part of the area's name.
    expect(calls[0]?.path).toBe("/api/files/gcal@work/uploads");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.body).toBe(file);
    expect(calls[0]?.init?.headers).toEqual({
      "content-type": "application/pdf",
      "x-pontix-file-name": "My%20CV%20(final).pdf",
      "x-pontix-token": "token-1",
    });
  });

  it("says it is bytes when the browser knew no type", async () => {
    const calls = serve(201, {});
    await uploadFile("gcal", new File(["x"], "blob"), "t");
    expect((calls[0]?.init?.headers as Record<string, string>)["content-type"]).toBe("application/octet-stream");
  });

  it("reports the server's reason, so the page can word it", async () => {
    serve(413, { error: "file_too_large" });
    expect(await uploadFile("gcal", file, "t")).toEqual({ ok: false, error: "file_too_large" });
    serve(507, { error: "store_full" });
    expect(await uploadFile("gcal", file, "t")).toEqual({ ok: false, error: "store_full" });
    serve(502, "not json");
    expect(await uploadFile("gcal", file, "t")).toEqual({ ok: false, error: "502" });
  });

  it("is not a success when a 2xx carries something other than the upload answer", async () => {
    for (const body of [{}, "<html>proxy</html>", null, { area: "gcal", ref: "nope", name: "x", size: 1 }, { area: "gcal", ref: REF, name: 3, size: 1 }]) {
      serve(200, body);
      expect(await uploadFile("gcal", file, "t"), JSON.stringify(body)).toEqual({ ok: false, error: "bad_response" });
    }
    vi.stubGlobal("fetch", () => Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new SyntaxError("bad json")) }));
    expect(await uploadFile("gcal", file, "t")).toEqual({ ok: false, error: "bad_response" });
  });

  it("reports a request that got no answer as a network failure", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    expect(await uploadFile("gcal", file, "t")).toEqual({ ok: false, error: "network" });
  });

  it("sends nothing for an area that is not shaped like one", async () => {
    const calls = serve(201, {});
    for (const area of ["../etc", "Gcal", "a/b", "", "gcal@"]) {
      expect(await uploadFile(area, file, "t"), area).toEqual({ ok: false, error: "unknown_area" });
    }
    expect(calls).toEqual([]);
  });
});

describe("deleteFile", () => {
  it("deletes a stored file and an upload through their own paths, with the CSRF header", async () => {
    const calls = serve(200, { deleted: true });
    expect(await deleteFile("telegram", "stored", REF, "token-1")).toBe(true);
    expect(await deleteFile("gcal@work", "upload", REF, "token-1")).toBe(true);
    expect(calls.map((call) => [call.path, call.init?.method])).toEqual([
      [`/api/files/telegram/${REF}`, "DELETE"],
      [`/api/files/gcal@work/uploads/${REF}`, "DELETE"],
    ]);
    expect(calls[0]?.init?.headers).toEqual({ "x-pontix-token": "token-1" });
  });

  it("is false when the file was not there or the request failed", async () => {
    serve(404, { error: "no_file" });
    expect(await deleteFile("telegram", "stored", REF, "t")).toBe(false);
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    expect(await deleteFile("telegram", "stored", REF, "t")).toBe(false);
  });

  it("sends nothing for a malformed area or ref", async () => {
    const calls = serve(200, {});
    expect(await deleteFile("../x", "stored", REF, "t")).toBe(false);
    expect(await deleteFile("telegram", "stored", "../../etc", "t")).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("how sizes and moments read", () => {
  it("writes sizes in binary units with at most one decimal", () => {
    expect(bytes(0)).toBe("0 B");
    expect(bytes(12)).toBe("12 B");
    expect(bytes(1024)).toBe("1 KiB");
    expect(bytes(1536)).toBe("1.5 KiB");
    expect(bytes(150 * 1024)).toBe("150 KiB");
    expect(bytes(50 * 1024 * 1024)).toBe("50 MiB");
    expect(bytes(1024 ** 3)).toBe("1 GiB");
    expect(bytes(-5)).toBe("0 B");
    expect(bytes(Number.NaN)).toBe("0 B");
  });

  it("writes a moment in UTC to the minute, the same in every time zone", () => {
    expect(stamp(Date.UTC(2026, 11, 9, 10, 30, 59))).toBe("2026-12-09 10:30");
  });
});
