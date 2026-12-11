import { describe, expect, it, vi } from "vitest";
import { IconFetcher, type IconBrowser } from "./icon-fetch.js";

// The production wiring of `IconBrowser`: a pool per fetch, from `@pontix/mcp-runtime`.
const pool = vi.hoisted(() => ({ fetchBytes: vi.fn(), close: vi.fn(async () => undefined) }));
vi.mock("@pontix/mcp-runtime", () => ({ BrowserPool: vi.fn(function () { return pool; }) }));

const ORIGIN = "https://www.shop.test";
const ICO = Uint8Array.from([0x00, 0x00, 0x01, 0x00, 1, 0, 1, 2]);

async function run(timeoutMs: number): Promise<void> {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const html = () => new Response("<html/>", { status: 200, headers: { "content-type": "text/html" } });
  const instance = new IconFetcher({ dir: join(mkdtempSync(join(tmpdir(), "pontix-icon-browser-")), "icons"), fetch: (async () => html()) as never, log: () => undefined, browserTimeoutMs: timeoutMs });
  instance.ensure("shop", `${ORIGIN}/favicon.ico`, [ORIGIN]);
  await instance.settled(2_000);
}

describe("the default icon browser", () => {
  it("asks the pool for the icon-keyed page and path, then closes it", async () => {
    pool.fetchBytes.mockResolvedValueOnce({ status: 200, contentType: "image/vnd.microsoft.icon", bytes: ICO, tooLarge: false });
    await run(500);
    expect(pool.fetchBytes).toHaveBeenCalledWith("icon-shop", [ORIGIN], `${ORIGIN}/`, "/favicon.ico", expect.any(Number));
    expect(pool.close).toHaveBeenCalled();
  });

  it("closes the pool when the fetch fails", async () => {
    pool.close.mockClear();
    pool.fetchBytes.mockRejectedValueOnce(new Error("boom"));
    await run(500);
    expect(pool.close).toHaveBeenCalled();
  });

  it("closes the pool at the deadline, while the fetch still never settles", async () => {
    pool.close.mockClear();
    pool.fetchBytes.mockImplementationOnce(() => new Promise(() => undefined));
    await run(50);
    expect(pool.close).toHaveBeenCalled();
  });

  it("never starts a browser when the deadline passed before it could", async () => {
    pool.close.mockClear();
    pool.fetchBytes.mockClear();
    const { BrowserPool } = await import("@pontix/mcp-runtime");
    vi.mocked(BrowserPool).mockClear();
    // Reach the production wiring directly, with a signal that is already aborted.
    const { defaultBrowser } = (await import("./icon-fetch.js")) as unknown as { defaultBrowser: IconBrowser };
    await expect(defaultBrowser("shop", [ORIGIN], `${ORIGIN}/`, "/favicon.ico", 10, AbortSignal.abort())).rejects.toThrow(/deadline/);
    expect(pool.fetchBytes).not.toHaveBeenCalled();
    expect(BrowserPool).not.toHaveBeenCalled();
  });
});
