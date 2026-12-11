import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IconFetcher } from "./icon-fetch.js";
import { createPanel } from "./server.js";
import { UpdateChecker } from "./updates.js";

/**
 * The wiring, end to end with stubs: an installed connector's icon URL (from
 * `pontix inspect`) and a catalog entry's (from the registry's `latest`
 * manifest) reach the fetcher, the file lands in the icon directory, and the
 * page's own icon list picks it up. No network, no logo: synthetic PNG bytes.
 */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
const PASSPHRASE = "a-long-enough-passphrase";
let dir: string;
let stop: () => Promise<void>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-icon-route-"));
});

afterEach(async () => {
  await stop?.();
  rmSync(dir, { recursive: true, force: true });
});

function module(id: string, icon?: unknown) {
  return {
    id,
    package: `@pontix/adapter-${id}`,
    version: "1.0.0",
    install: "npm",
    displayName: id,
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    ...(icon === undefined ? {} : { icon }),
    credentials: [],
    tools: [],
  };
}

async function start(options: { icon?: unknown; off?: boolean; listed?: string[]; hold?: boolean } = {}) {
  const inspect = join(dir, "inspect.json");
  writeFileSync(inspect, JSON.stringify({ modules: [module("shop", options.icon)] }));
  const cli = join(dir, "pontix");
  writeFileSync(cli, `#!/bin/sh\ncat "${inspect}"\n`, { mode: 0o755 });
  const icons = join(dir, "icons");

  const requested: string[] = [];
  let release: () => void = () => undefined;
  const gate = options.hold === true ? new Promise<void>((resolve) => (release = resolve)) : undefined;
  const iconFetch = vi.fn(async (input: unknown) => {
    requested.push(String(input));
    await gate;
    return new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });
  });
  const registry = vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url.includes("/-/v1/search")) {
      return new Response(JSON.stringify({ objects: (options.listed ?? []).map((id) => ({ package: { name: `@pontix/adapter-${id}` } })) }));
    }
    const name = decodeURIComponent(url.split("/").slice(-2, -1)[0] ?? "");
    return new Response(
      JSON.stringify({
        name,
        version: "1.2.3",
        description: "",
        pontix: { displayName: "Listed", category: "other", icon: `https://${name.split("-").pop()}.example.test/icon.png` },
      }),
    );
  });

  const { server, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: join(dir, "panel.json"),
    catalogPath: join(dir, "catalog.json"),
    sources: { cli, envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: icons },
    port: 0,
    updates: options.off === true ? null : new UpdateChecker({ fetch: registry as never }),
    iconGraceMs: 60_000,
    iconFetcher: options.off === true ? null : new IconFetcher({ dir: icons, fetch: iconFetch as never, log: () => undefined }),
  });
  const address = await listen();
  const base = `http://127.0.0.1:${address.port}`;
  stop = () => new Promise<void>((done) => server.close(() => done()));
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASSPHRASE }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const get = (path: string) => fetch(`${base}${path}`, { headers: { cookie } });
  return { get, requested, icons, release: () => release() };
}

describe("icons for installed connectors", () => {
  it("fetches the manifest's icon on the module list and lists it on the next ask", async () => {
    const panel = await start({ icon: "https://shop.example.test/icon.png" });

    await panel.get("/api/modules");
    const icons = (await (await panel.get("/api/icons?ids=")).json()) as { ids: string[] };

    expect(panel.requested).toEqual(["https://shop.example.test/icon.png"]);
    expect(icons.ids).toEqual(["shop"]);
    const served = await panel.get("/icons/shop");
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG);
  });

  it("does not answer the module list any slower than the download", async () => {
    const panel = await start({ icon: "https://shop.example.test/icon.png", hold: true });
    // The download is started and stays pending; the list must still answer.
    const response = await panel.get("/api/modules");
    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(panel.requested).toEqual(["https://shop.example.test/icon.png"]));
    expect(existsSync(join(panel.icons, "shop.png"))).toBe(false);
    panel.release();
    await vi.waitFor(async () => expect(((await (await panel.get("/api/icons?ids=")).json()) as { ids: string[] }).ids).toEqual(["shop"]));
  });

  it("never fetches a URL the manifest may not carry", async () => {
    for (const icon of ["http://shop.example.test/icon.png", "https://shop.example.test/icon.svg", "https://10.0.0.1/icon.png", 5]) {
      const panel = await start({ icon });
      await panel.get("/api/modules");
      await panel.get("/api/icons?ids=");
      expect(panel.requested, String(icon)).toEqual([]);
      await stop();
    }
  });

  it("fetches nothing when outbound requests are switched off", async () => {
    const panel = await start({ icon: "https://shop.example.test/icon.png", off: true });
    await panel.get("/api/modules");
    await panel.get("/api/catalog");
    expect(panel.requested).toEqual([]);
    expect(existsSync(panel.icons)).toBe(false);
  });
});

describe("icons for connectors in the live catalog", () => {
  it("fetches the registry manifest's icon for a connector that is not installed", async () => {
    const panel = await start({ listed: ["cinema"] });

    await panel.get("/api/catalog");
    const icons = (await (await panel.get("/api/icons?ids=cinema"))).json() as Promise<{ ids: string[] }>;

    expect(panel.requested).toEqual(["https://cinema.example.test/icon.png"]);
    expect((await icons).ids).toEqual(["cinema"]);
  });
});
