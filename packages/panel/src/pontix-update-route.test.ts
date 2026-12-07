import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReleaseChecker } from "./pontix-updates.js";
import { createPanel } from "./server.js";
import { UpdateChecker } from "./updates.js";

/** `GET /api/pontix-update`, with stubs for every network client. */

const PASSPHRASE = "a-long-enough-passphrase";
let dir: string;
let stop: (() => Promise<void>) | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-update-route-"));
});
afterEach(async () => {
  await stop?.();
  stop = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function get(options: { off?: boolean; manifest?: boolean; fetcher: ReturnType<typeof vi.fn> }): Promise<Response> {
  const manifestPath = join(dir, "manifest.json");
  if (options.manifest !== false) writeFileSync(manifestPath, JSON.stringify({ "packages/panel": "0.5.0" }));
  const { server, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: join(dir, "panel.json"),
    sources: { cli: "true", envFile: join(dir, "e"), statusFile: join(dir, "s"), iconDir: join(dir, "icons") },
    port: 0,
    container: true,
    manifestPath,
    ...(options.off === true
      ? { updates: null }
      : { updates: new UpdateChecker({ fetch: vi.fn() as never }), releases: new ReleaseChecker({ fetch: options.fetcher as never }) }),
  });
  const address = await listen();
  const url = `http://127.0.0.1:${address.port}`;
  stop = () => new Promise<void>((done) => server.close(() => done()));
  const login = await fetch(`${url}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASSPHRASE }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return fetch(`${url}/api/pontix-update`, { headers: { cookie } });
}

describe("GET /api/pontix-update", () => {
  it("needs a session", async () => {
    const { server, listen } = createPanel({
      passphrase: PASSPHRASE,
      configPath: join(dir, "panel.json"),
      sources: { cli: "true", envFile: join(dir, "e"), statusFile: join(dir, "s"), iconDir: join(dir, "icons") },
      port: 0,
      updates: null,
    });
    const address = await listen();
    stop = () => new Promise<void>((done) => server.close(() => done()));
    expect((await fetch(`http://127.0.0.1:${address.port}/api/pontix-update`)).status).toBe(401);
    void server;
  });

  it("sends no request at all when the check is off", async () => {
    const fetcher = vi.fn();
    const response = await get({ off: true, fetcher });
    expect(await response.json()).toMatchObject({ enabled: false, state: "unknown", releases: [] });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reports a newer release with its notes", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify([
            { tag_name: "@pontix/panel@0.6.0", draft: false, prerelease: false, body: "- a fix", html_url: "https://github.com/getpontix/pontix/releases/tag/x", published_at: "2026-12-06T00:00:00Z" },
          ]),
        ),
    );
    const answer = (await (await get({ fetcher })).json()) as { state: string; install: string; releases: { notes: string }[] };
    expect(answer).toMatchObject({ enabled: true, state: "available", install: "docker" });
    expect(answer.releases[0]?.notes).toBe("- a fix");
  });

  it("is unknown, and asks nothing, when the build has no manifest", async () => {
    const fetcher = vi.fn();
    const answer = (await (await get({ fetcher, manifest: false })).json()) as { state: string };
    expect(answer.state).toBe("unknown");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
