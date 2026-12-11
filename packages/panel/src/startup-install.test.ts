import type { NoVersionReason, VersionChoice } from "./compatible-version.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LayerRefusal } from "./module-layer.js";
import { MAX_ATTEMPTS, RETRY_DELAYS_MS, StartupInstaller, installedFromCli, type StartupInstallerOptions } from "./startup-install.js";

let dir: string;
let configPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-startup-"));
  configPath = join(dir, "panel.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function enable(...ids: unknown[]): void {
  writeFileSync(configPath, JSON.stringify({ enabled: ids }));
}

function setup(overrides: Partial<StartupInstallerOptions> & { installed?: string[]; versions?: Record<string, string | null> } = {}) {
  const { installed = [], versions = {}, ...rest } = overrides;
  const install = vi.fn(async ({ id, version }: { id: string; version: string }) => ({ id, version, previous: null, path: "/x" }));
  // A version, null for an unreachable registry, or a NoVersionReason.
  const latest = vi.fn(async (id: string): Promise<VersionChoice> => {
    const wanted = id in versions ? (versions[id] as string | null) : "1.0.0";
    if (wanted === null) return { ok: false, reason: "registry_unavailable" };
    return /^\d/.test(wanted) ? { ok: true, version: wanted } : { ok: false, reason: wanted as NoVersionReason };
  });
  const logs: string[] = [];
  let clock = 1_000_000;
  const installer = new StartupInstaller({
    configPath,
    installedIds: async () => new Set(installed),
    layer: { install },
    latest,
    log: (line) => logs.push(line),
    now: () => clock,
    ...rest,
  });
  return { installer, install, latest, logs, advance: (ms: number) => (clock += ms) };
}

describe("StartupInstaller, when no version can be chosen", () => {
  it("keeps retrying an unreachable registry", async () => {
    enable("telegram");
    const { installer, install, latest, advance } = setup({ versions: { telegram: null } });

    await installer.run();

    expect(install).not.toHaveBeenCalled();
    expect(installer.status()[0]).toMatchObject({ state: "waiting", code: "registry", attempts: 1 });

    // Not due yet: the registry is not asked again.
    await installer.run();
    expect(latest).toHaveBeenCalledTimes(1);

    // Past the backoff the registry is asked again, and a registry still down keeps waiting.
    advance(RETRY_DELAYS_MS[0]!);
    await installer.run();
    expect(latest).toHaveBeenCalledTimes(2);
    expect(install).not.toHaveBeenCalled();
    expect(installer.status()[0]).toMatchObject({ state: "waiting", code: "registry", attempts: 2 });
  });

  it.each(["no_compatible_version", "core_unknown"] as const)("treats %s as final for this start, with its own reason", async (reason) => {
    enable("telegram");
    const { installer, install, latest, advance } = setup({ versions: { telegram: reason } });

    await installer.run();

    expect(install).not.toHaveBeenCalled();
    expect(installer.status()[0]).toMatchObject({ state: "failed", code: reason });
    expect(installer.status()[0]?.message).not.toContain("unreachable");

    advance(60 * 60_000);
    await installer.run();
    expect(latest).toHaveBeenCalledTimes(1);
  });
});

describe("StartupInstaller", () => {
  it("installs every enabled connector that is missing, at the registry's latest", async () => {
    enable("telegram", "wallapop");
    const { installer, install } = setup({ versions: { telegram: "0.4.0", wallapop: "2.1.3" } });

    await installer.run();

    expect(install.mock.calls.map(([request]) => request)).toEqual([
      { id: "telegram", version: "0.4.0" },
      { id: "wallapop", version: "2.1.3" },
    ]);
    expect(installer.status()).toEqual([]);
  });

  it("reports the refused connector and still installs the other one", async () => {
    enable("telegram", "wallapop");
    const { installer, install, logs } = setup();
    install.mockImplementationOnce(async () => {
      throw new LayerRefusal("provenance_invalid", "The release was not built by the official workflow.");
    });

    await installer.run();

    expect(install).toHaveBeenCalledTimes(2);
    expect(installer.status()).toEqual([
      { id: "telegram", state: "failed", code: "provenance_invalid", message: "The release was not built by the official workflow.", attempts: 1 },
    ]);
    expect(logs.join("\n")).toContain("start-up install telegram: gave up (provenance_invalid)");
    expect(logs.join("\n")).toContain("start-up install wallapop 1.0.0: ok");
  });

  it("installs nothing and says what to do when module updates are off", async () => {
    enable("telegram");
    const { installer, install, latest } = setup({ layer: undefined as never });

    await installer.run();

    expect(install).not.toHaveBeenCalled();
    expect(latest).not.toHaveBeenCalled();
    const [status] = installer.status();
    expect(status).toMatchObject({ id: "telegram", state: "needs_install", attempts: 0 });
    expect(status?.message).toContain("PONTIX_PANEL_MODULE_UPDATES=false");
    expect(status?.message).toContain("to install this connector");
  });

  it("makes no request for a connector the image or the layer already has", async () => {
    enable("telegram", "wallapop");
    const { installer, install, latest } = setup({ installed: ["telegram", "wallapop"] });

    await installer.run();

    expect(latest).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    expect(installer.status()).toEqual([]);
  });

  it("never installs a connector that is not enabled", async () => {
    enable("telegram");
    const { installer, install } = setup();

    await installer.run();

    expect(install.mock.calls.map(([request]) => request.id)).toEqual(["telegram"]);
  });

  it("does nothing without a config file, and with one that cannot be read", async () => {
    const missing = setup();
    await missing.installer.run();
    expect(missing.install).not.toHaveBeenCalled();

    writeFileSync(configPath, "{ not json");
    const broken = setup();
    await broken.installer.run();
    expect(broken.install).not.toHaveBeenCalled();
    expect(broken.logs.join("\n")).toContain("cannot be read");
  });

  it("ignores and logs anything that is not a connector id", async () => {
    enable("../evil", "Telegram", 7, "telegram", "telegram");
    const installed: string[] = [];
    const { installer, install, logs } = setup({ installed });

    await installer.run();
    installed.push("telegram");
    await installer.run();

    expect(install.mock.calls.map(([request]) => request.id)).toEqual(["telegram"]);
    expect(logs.filter((line) => line.includes("ignoring"))).toHaveLength(3);
  });

  it("retries a network failure on the backoff, and stops at the bound", async () => {
    enable("telegram");
    const { installer, install, advance } = setup();
    install.mockRejectedValue(new LayerRefusal("network", "The registry could not be reached."));

    await installer.run();
    expect(installer.status()[0]).toMatchObject({ state: "waiting", code: "network", attempts: 1 });
    expect(installer.status()[0]?.nextAttemptAt).toBe(new Date(1_000_000 + RETRY_DELAYS_MS[0]!).toISOString());

    // Not due yet: no new attempt.
    await installer.run();
    expect(install).toHaveBeenCalledTimes(1);

    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt += 1) {
      advance(RETRY_DELAYS_MS[attempt - 2]!);
      await installer.run();
      expect(install).toHaveBeenCalledTimes(attempt);
    }
    expect(installer.status()[0]).toMatchObject({ state: "failed", attempts: MAX_ATTEMPTS });
    expect(installer.status()[0]).not.toHaveProperty("nextAttemptAt");

    advance(10 * 60 * 60 * 1000);
    await installer.run();
    expect(install).toHaveBeenCalledTimes(MAX_ATTEMPTS);
  });

  it("does not retry a refusal, because trying again cannot change the answer", async () => {
    enable("telegram");
    const { installer, install, advance } = setup();
    install.mockRejectedValue(new LayerRefusal("integrity_mismatch", "The download does not match its checksum."));

    await installer.run();
    advance(60 * 60 * 1000);
    await installer.run();

    expect(install).toHaveBeenCalledTimes(1);
    expect(installer.status()[0]).toMatchObject({ state: "failed", code: "integrity_mismatch" });
  });

  it("treats a registry with no release as a failure that can pass", async () => {
    enable("telegram");
    const { installer, install, latest, advance } = setup({ versions: { telegram: null } });

    await installer.run();

    expect(install).not.toHaveBeenCalled();
    expect(installer.status()[0]).toMatchObject({ state: "waiting", code: "registry" });

    // The registry comes back: the retry after the backoff installs and clears the entry.
    latest.mockResolvedValueOnce({ ok: true, version: "1.2.0" });
    advance(RETRY_DELAYS_MS[0]!);
    await installer.run();

    expect(install).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledWith({ id: "telegram", version: "1.2.0" });
    expect(installer.status()).toEqual([]);
  });

  it("recovers on a later round and drops what was disabled or installed meanwhile", async () => {
    enable("telegram", "wallapop");
    const { installer, install, advance } = setup();
    install.mockRejectedValue(new LayerRefusal("network", "down"));
    await installer.run();
    expect(installer.status().map((entry) => entry.id)).toEqual(["telegram", "wallapop"]);

    enable("telegram");
    install.mockResolvedValue({ id: "telegram", version: "1.0.0", previous: null, path: "/x" });
    advance(RETRY_DELAYS_MS[0]!);
    await installer.run();

    expect(installer.status()).toEqual([]);
    expect(install.mock.calls.at(-1)?.[0]).toEqual({ id: "telegram", version: "1.0.0" });
    expect(install).toHaveBeenCalledTimes(3);
  });

  it("keeps the previous state and retries when it cannot tell what is installed", async () => {
    enable("telegram");
    const installedIds = vi.fn<() => Promise<ReadonlySet<string>>>().mockRejectedValueOnce(new Error("inspect timed out"));
    installedIds.mockResolvedValue(new Set());
    const { installer, install, logs } = setup({ installedIds });

    await installer.run();
    expect(install).not.toHaveBeenCalled();
    expect(logs.join("\n")).toContain("inspect timed out");
    expect(installer.status()).toEqual([
      { id: "", state: "unchecked", code: "inspect", message: expect.stringContaining("inspect timed out"), attempts: 1, retrying: true },
    ]);

    await installer.run();
    expect(install).toHaveBeenCalledTimes(1);
    expect(installer.status()).toEqual([]);
  });

  it("retries a failed listing on the backoff, with the problem visible meanwhile", async () => {
    vi.useFakeTimers();
    try {
      enable("telegram");
      const installedIds = vi.fn<() => Promise<ReadonlySet<string>>>().mockRejectedValueOnce(new Error("inspect timed out"));
      installedIds.mockResolvedValue(new Set());
      const { installer, install } = setup({ installedIds, now: Date.now });

      installer.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(installer.status()[0]).toMatchObject({ state: "unchecked" });

      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]!);
      expect(install).toHaveBeenCalledTimes(1);
      expect(installer.status()).toEqual([]);
      installer.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says whether another look is scheduled, and gives up after the bound", async () => {
    enable("telegram");
    const installedIds = vi.fn<() => Promise<ReadonlySet<string>>>().mockRejectedValue(new Error("down"));
    const { installer } = setup({ installedIds, maxAttempts: 2 });

    await installer.run();
    expect(installer.status()[0]).toMatchObject({ state: "unchecked", retrying: true });
    await installer.run();
    expect(installer.status()[0]).toMatchObject({ state: "unchecked", attempts: 2, retrying: false });
  });

  it("keeps reporting stuck connectors when the config cannot be read", async () => {
    enable("telegram");
    const { installer, install } = setup();
    install.mockRejectedValue(new LayerRefusal("integrity_mismatch", "no"));
    await installer.run();

    writeFileSync(configPath, "{ not json");

    expect(installer.status().map((entry) => entry.id)).toEqual(["telegram"]);
  });

  it("says which switch is off when it cannot install", async () => {
    enable("telegram");
    const registryOff = setup({ latest: undefined as never });
    await registryOff.installer.run();
    expect(registryOff.installer.status()[0]).toMatchObject({ state: "needs_install", code: "registry_off" });
    expect(registryOff.installer.status()[0]?.message).toContain("PONTIX_PANEL_UPDATE_CHECK=off");

    const updatesOff = setup({ layer: undefined as never });
    await updatesOff.installer.run();
    expect(updatesOff.installer.status()[0]).toMatchObject({ code: "module_updates_off" });
  });

  it("stops reporting a stuck connector once it is disabled, installed by hand or uninstalled", async () => {
    enable("telegram", "wallapop");
    const installed: string[] = [];
    const { installer, install } = setup({ installed });
    install.mockRejectedValue(new LayerRefusal("integrity_mismatch", "no"));
    await installer.run();
    expect(installer.status().map((entry) => entry.id)).toEqual(["telegram", "wallapop"]);

    // Disabled: gone from the very next read, with no pass in between.
    enable("telegram");
    expect(installer.status().map((entry) => entry.id)).toEqual(["telegram"]);

    // Installed by hand: gone at the next pass.
    installed.push("telegram");
    await installer.run();
    expect(installer.status()).toEqual([]);

    // Uninstalled again: it is a new problem, attempted afresh.
    installed.pop();
    install.mockResolvedValue({ id: "telegram", version: "1.0.0", previous: null, path: "/x" });
    await installer.run();
    expect(install).toHaveBeenLastCalledWith({ id: "telegram", version: "1.0.0" });
  });

  it("re-reads what is installed now and then while something is stuck", async () => {
    vi.useFakeTimers();
    try {
      enable("telegram");
      const installed: string[] = [];
      const { installer, install } = setup({ installed, now: Date.now });
      install.mockRejectedValue(new LayerRefusal("integrity_mismatch", "no"));
      installer.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(installer.status()).toHaveLength(1);

      installed.push("telegram");
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(installer.status()).toEqual([]);
      installer.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never rejects from start(), and stop() ends the schedule", async () => {
    vi.useFakeTimers();
    try {
      enable("telegram");
      const { installer, install } = setup({ now: Date.now });
      install.mockRejectedValue(new LayerRefusal("network", "down"));

      installer.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(install).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]!);
      expect(install).toHaveBeenCalledTimes(2);

      installer.stop();
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[1]!);
      expect(install).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("installedFromCli", () => {
  it("lists what the CLI holds, so an enabled id it does not list counts as missing", async () => {
    const cli = join(dir, "pontix");
    const module = (id: string) => ({ id, displayName: id, homepage: "https://example.test", sourceKind: "private_api", category: "other", credentials: [], tools: [] });
    writeFileSync(cli, `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify({ modules: [module("mercadona")] })}\nJSON\n`, { mode: 0o755 });
    enable("mercadona", "telegram");
    const sources = { cli, envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") };
    const install = vi.fn(async ({ id, version }: { id: string; version: string }) => ({ id, version, previous: null, path: "/x" }));
    const latest = vi.fn(async (): Promise<VersionChoice> => ({ ok: true, version: "1.0.0" }));

    expect([...(await installedFromCli(configPath, sources)())]).toEqual(["mercadona"]);

    const installer = new StartupInstaller({ configPath, installedIds: installedFromCli(configPath, sources), layer: { install }, latest, log: () => undefined });
    await installer.run();
    expect(install.mock.calls.map(([request]) => request.id)).toEqual(["telegram"]);
  });
});
