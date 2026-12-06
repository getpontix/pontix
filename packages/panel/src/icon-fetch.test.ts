import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAILURE_TTL_MS, IconFetcher, isFetchableIconUrl, sniff } from "./icon-fetch.js";
import { MAX_ICON_BYTES } from "./icons.js";

/**
 * Synthetic bytes only: each is the smallest header `sniff` recognises, never a
 * real logo. `fetch` is injected, so nothing here touches a network.
 */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const ICO = Uint8Array.from([0x00, 0x00, 0x01, 0x00, 1, 0, 1, 2]);
const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 9]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
const URL_PNG = "https://assets.example.test/icon.png";

function image(bytes: Uint8Array, type = "image/png", init: ResponseInit = {}): Response {
  return new Response(bytes, { status: 200, headers: { "content-type": type }, ...init });
}

let dir: string;
let icons: string;
let log: ReturnType<typeof vi.fn<(message: string) => void>>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-icon-fetch-"));
  icons = join(dir, "icons");
  log = vi.fn<(message: string) => void>();
});

afterEach(() => {
  chmodSync(dir, 0o755);
  rmSync(dir, { recursive: true, force: true });
});

function fetcher(fake: (url: string) => Promise<Response> | Response, extra: { now?: () => number } = {}) {
  const calls: string[] = [];
  const fetchFn = vi.fn(async (input: unknown) => {
    calls.push(String(input));
    return fake(String(input));
  });
  const instance = new IconFetcher({ dir: icons, fetch: fetchFn as never, log, ...extra });
  return { instance, calls, fetchFn };
}

async function run(instance: IconFetcher, id: string, url: unknown = URL_PNG): Promise<void> {
  instance.ensure(id, url);
  await instance.settled(2_000);
}

describe("icon downloads", () => {
  it("writes the icon as <id>.<ext> and leaves no staging file behind", async () => {
    const { instance, calls } = fetcher(() => image(PNG));
    await run(instance, "wallapop");

    expect(calls).toEqual([URL_PNG]);
    expect(readFileSync(join(icons, "wallapop.png"))).toEqual(Buffer.from(PNG));
    expect(readdirSync(icons)).toEqual(["wallapop.png"]);
  });

  it.each([
    ["ico", ICO, "image/vnd.microsoft.icon"],
    ["ico", ICO, "image/x-icon"],
    ["webp", WEBP, "image/webp"],
    ["jpg", JPEG, "image/jpeg"],
  ] as const)("accepts %s bytes served as %s", async (extension, bytes, type) => {
    const { instance } = fetcher(() => image(bytes, type));
    await run(instance, "svc");
    expect(existsSync(join(icons, `svc.${extension}`))).toBe(true);
  });

  it("accepts a content type with parameters", async () => {
    const { instance } = fetcher(() => image(PNG, "Image/PNG; charset=binary"));
    await run(instance, "svc");
    expect(existsSync(join(icons, "svc.png"))).toBe(true);
  });

  it("never replaces a file the operator put there, whatever its type", async () => {
    mkdirSync(icons, { recursive: true });
    writeFileSync(join(icons, "svc.svg"), "<svg/>");
    const { instance, fetchFn } = fetcher(() => image(PNG));
    await run(instance, "svc");

    expect(fetchFn).not.toHaveBeenCalled();
    expect(readdirSync(icons)).toEqual(["svc.svg"]);
  });

  it("does not replace a file that appears while the download runs", async () => {
    const { instance } = fetcher(() => {
      // The operator drops a file in after the request went out.
      mkdirSync(icons, { recursive: true });
      writeFileSync(join(icons, "svc.png"), "operator");
      return image(PNG);
    });
    await run(instance, "svc");

    expect(readFileSync(join(icons, "svc.png"), "utf8")).toBe("operator");
    expect(readdirSync(icons)).toEqual(["svc.png"]);
  });

  it("refuses SVG even when the response claims to be a PNG", async () => {
    const { instance } = fetcher(() => image(new TextEncoder().encode("<svg xmlns='x'><script/></svg>")));
    await run(instance, "svc");
    expect(existsSync(icons) ? readdirSync(icons) : []).toEqual([]);
  });

  it("refuses an SVG content type and an svg URL without asking", async () => {
    const { instance, fetchFn } = fetcher(() => image(PNG, "image/svg+xml"));
    await run(instance, "svc");
    await run(instance, "other", "https://assets.example.test/icon.svg");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(existsSync(icons) ? readdirSync(icons) : []).toEqual([]);
  });

  it("refuses bytes that are not the type the headers claim", async () => {
    // PNG bytes under an ICO content type: a mismatch is refused, not guessed.
    const { instance } = fetcher(() => image(PNG, "image/x-icon"));
    await run(instance, "svc");
    expect(existsSync(icons) ? readdirSync(icons) : []).toEqual([]);

    const wrongMagic = fetcher(() => image(Uint8Array.from([1, 2, 3, 4, 5]), "image/png"));
    await run(wrongMagic.instance, "svc2");
    expect(existsSync(join(icons, "svc2.png"))).toBe(false);
  });

  it("refuses a body over the cap, abandoning it while streaming", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 64 * 1024;
        controller.enqueue(Uint8Array.from({ length: 64 * 1024 }, (_, i) => (i === 0 ? 0x89 : 0x50)));
        if (pulled > 10 * MAX_ICON_BYTES) controller.close();
      },
    });
    const { instance } = fetcher(() => new Response(body, { status: 200, headers: { "content-type": "image/png" } }));
    await run(instance, "svc");

    expect(existsSync(icons) ? readdirSync(icons) : []).toEqual([]);
    expect(pulled).toBeLessThan(10 * MAX_ICON_BYTES);
  });

  it("refuses a declared length over the cap without reading", async () => {
    const { instance } = fetcher(() => image(PNG, "image/png", { headers: { "content-type": "image/png", "content-length": String(MAX_ICON_BYTES + 1) } }));
    await run(instance, "svc");
    expect(existsSync(icons) ? readdirSync(icons) : []).toEqual([]);
  });

  it("accepts a file of exactly the cap", async () => {
    const exact = new Uint8Array(MAX_ICON_BYTES);
    exact.set(PNG);
    const { instance } = fetcher(() => image(exact));
    await run(instance, "svc");
    expect(existsSync(join(icons, "svc.png"))).toBe(true);
  });

  it.each([
    "http://assets.example.test/icon.png",
    "https://user:pw@assets.example.test/icon.png",
    "https://127.0.0.1/icon.png",
    "https://[::1]/icon.png",
    "https://localhost/icon.png",
    "ftp://assets.example.test/icon.png",
    "/icon.png",
    "",
    42,
  ])("never requests %s", async (url) => {
    const { instance, fetchFn } = fetcher(() => image(PNG));
    await run(instance, "svc", url);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("ignores an id that is not a plain connector id", async () => {
    const { instance, fetchFn } = fetcher(() => image(PNG));
    for (const id of ["../evil", "a/b", ".env", "UPPER", ""]) await run(instance, id);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("follows one https redirect and no more", async () => {
    const one = fetcher((url) =>
      url === URL_PNG ? new Response(null, { status: 302, headers: { location: "/moved.png" } }) : image(PNG),
    );
    await run(one.instance, "svc");
    expect(one.calls).toEqual([URL_PNG, "https://assets.example.test/moved.png"]);
    expect(existsSync(join(icons, "svc.png"))).toBe(true);

    const two = fetcher(() => new Response(null, { status: 301, headers: { location: "/again.png" } }));
    await run(two.instance, "loop");
    expect(two.calls).toHaveLength(2);
    expect(existsSync(join(icons, "loop.png"))).toBe(false);
  });

  it("refuses a redirect to http", async () => {
    const { instance, calls } = fetcher(() => new Response(null, { status: 302, headers: { location: "http://assets.example.test/icon.png" } }));
    await run(instance, "svc");
    expect(calls).toEqual([URL_PNG]);
    expect(existsSync(icons) ? readdirSync(icons) : []).toEqual([]);
  });

  it("refuses any status but 200", async () => {
    const { instance } = fetcher(() => new Response(PNG, { status: 203, headers: { "content-type": "image/png" } }));
    await run(instance, "a");
    const notFound = fetcher(() => new Response("nope", { status: 404 }));
    await run(notFound.instance, "b");
    expect(existsSync(icons) ? readdirSync(icons) : []).toEqual([]);
  });

  it("gives up after the timeout", async () => {
    const hang = vi.fn((_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      }),
    );
    const instance = new IconFetcher({ dir: icons, fetch: hang as never, log, timeoutMs: 20 });
    await run(instance, "svc");
    expect(existsSync(icons) ? readdirSync(icons) : []).toEqual([]);
  });
});

describe("retrying", () => {
  it("remembers a failure for an hour, then tries again", async () => {
    let clock = 1_000;
    let fail = true;
    const { instance, fetchFn } = fetcher(() => (fail ? new Response("down", { status: 503 }) : image(PNG)), {
      now: () => clock,
    });

    await run(instance, "svc");
    await run(instance, "svc");
    await run(instance, "svc");
    expect(fetchFn).toHaveBeenCalledTimes(1);

    fail = false;
    clock += FAILURE_TTL_MS - 1;
    await run(instance, "svc");
    expect(fetchFn).toHaveBeenCalledTimes(1);

    clock += 2;
    await run(instance, "svc");
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(existsSync(join(icons, "svc.png"))).toBe(true);
  });

  it("asks once for concurrent requests for the same id", async () => {
    let release: (response: Response) => void = () => undefined;
    const { instance, fetchFn } = fetcher(() => new Promise<Response>((resolve) => (release = resolve)));

    instance.ensure("svc", URL_PNG);
    instance.ensure("svc", URL_PNG);
    instance.ensure("svc", URL_PNG);
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(1));
    release(image(PNG));
    await instance.settled(2_000);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(existsSync(join(icons, "svc.png"))).toBe(true);
  });

  it("returns from settled after its limit when a download is still running", async () => {
    const { instance } = fetcher(() => new Promise<Response>(() => undefined));
    instance.ensure("svc", URL_PNG);
    const started = Date.now();
    await instance.settled(30);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe("an icon directory that cannot be written", () => {
  it("logs once, falls back to lettering and does not throw", async () => {
    chmodSync(dir, 0o555);
    const { instance } = fetcher(() => image(PNG));
    await run(instance, "a");
    await run(instance, "b");

    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toContain("cannot store connector icons");
    chmodSync(dir, 0o755);
    expect(existsSync(icons)).toBe(false);
  });
});

describe("sniff and the URL gate", () => {
  it("names each raster type by its first bytes and nothing else", () => {
    expect(sniff(PNG)).toBe("png");
    expect(sniff(ICO)).toBe("ico");
    expect(sniff(WEBP)).toBe("webp");
    expect(sniff(JPEG)).toBe("jpg");
    expect(sniff(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]))).toBeUndefined();
    expect(sniff(new TextEncoder().encode("<svg"))).toBeUndefined();
    expect(sniff(new Uint8Array(0))).toBeUndefined();
  });

  it("accepts a manifest URL on a named host with a raster extension", () => {
    expect(isFetchableIconUrl("https://telegram.org/img/apple-touch-icon.png")).toBe(true);
    expect(isFetchableIconUrl("https://tienda.example.test/favicon.ico?v=2")).toBe(true);
    expect(isFetchableIconUrl("https://example.test/icon.svg")).toBe(false);
    expect(isFetchableIconUrl("https://example.test/icon")).toBe(false);
  });
});
