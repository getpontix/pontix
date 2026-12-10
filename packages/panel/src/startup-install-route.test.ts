import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPanel } from "./server.js";
import type { StartupInstallStatus } from "./startup-install.js";

const PASSPHRASE = "a-long-enough-passphrase";
let dir: string;
let stop: (() => Promise<void>) | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-startup-route-"));
});
afterEach(async () => {
  await stop?.();
  stop = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function modules(startupInstalls?: { status(): readonly StartupInstallStatus[] }) {
  const cli = join(dir, "pontix");
  writeFileSync(cli, `#!/bin/sh\necho '{"modules":[]}'\n`, { mode: 0o755 });
  const { server, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: join(dir, "panel.json"),
    sources: { cli, envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
    port: 0,
    updates: null,
    container: true,
    ...(startupInstalls === undefined ? {} : { startupInstalls }),
  });
  const address = await listen();
  stop = () => new Promise<void>((done) => server.close(() => done()));
  const base = `http://127.0.0.1:${address.port}`;
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASSPHRASE }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return (await fetch(`${base}/api/modules`, { headers: { cookie } })).json() as Promise<Record<string, unknown>>;
}

describe("GET /api/modules and start-up installs", () => {
  it("reports each enabled connector that is not installed, with its own message", async () => {
    const pending: StartupInstallStatus[] = [
      { id: "telegram", state: "failed", code: "provenance_invalid", message: "The release was not built by the official workflow.", attempts: 1 },
    ];

    const answer = await modules({ status: () => pending });

    expect(answer["pendingInstalls"]).toEqual(pending);
  });

  it("says nothing when there is nothing wrong", async () => {
    expect(await modules({ status: () => [] })).not.toHaveProperty("pendingInstalls");
  });
});
