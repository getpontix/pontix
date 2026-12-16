import { DENY_EVERYTHING, createLogger, type Adapter, type AdapterSession, type PermissionPolicy } from "@pontix/core";
import { describe, expect, it, vi } from "vitest";
import { followLayerAndPanel, type Served, type Watchers } from "./follow.js";
import type { AdapterEntry } from "./registry.js";

/**
 * How the server is wired to the layer and the panel: which of the two
 * watchers get the means to add and remove connectors, and what the panel's
 * choice is allowed to select from.
 */

const adapter = (id: string): Adapter<AdapterSession> => ({ id }) as unknown as Adapter<AdapterSession>;
const entry: AdapterEntry = { source: "installed", path: "/x/index.js" };

function setup(options: {
  follow: true | undefined;
  enabled: readonly string[] | undefined;
  loaded?: ReadonlyMap<string, AdapterEntry>;
  adapters?: readonly Adapter<AdapterSession>[];
  permissions?: PermissionPolicy;
}) {
  const served: Served = {
    setEnabled: vi.fn(async () => undefined),
    setThirdPartyConsent: vi.fn(async () => undefined),
    setPermissions: vi.fn(async () => undefined),
    replaceModule: vi.fn(async () => undefined),
    addModule: vi.fn(async () => undefined),
    removeModule: vi.fn(async () => undefined),
  };
  const stopLayer = vi.fn();
  const stopPanel = vi.fn();
  const watchLayer = vi.fn(() => stopLayer);
  const watchPanel = vi.fn(() => stopPanel);
  const stop = followLayerAndPanel({
    served,
    adapters: options.adapters ?? [adapter("alpha")],
    loadedEntries: options.loaded ?? new Map([["alpha", entry]]),
    follow: options.follow,
    enabled: options.enabled,
    since: undefined,
    thirdPartyConsent: {},
    ...(options.permissions === undefined ? {} : { permissions: options.permissions }),
    logger: createLogger("error", "test"),
    watchers: { watchLayer, watchPanel } as unknown as Watchers,
  });
  return {
    served,
    stop,
    stopLayer,
    stopPanel,
    layerArgs: () => (watchLayer.mock.calls[0] as unknown as [Parameters<Watchers["watchLayer"]>[0]])[0],
    panelArgs: () => (watchPanel.mock.calls[0] as unknown as [Parameters<Watchers["watchPanel"]>[0]])[0],
    watchPanel,
  };
}

describe("when modules were named on the command line", () => {
  it("follows the layer's newer code but never adds or removes a module, and does not follow the panel", () => {
    const wired = setup({ follow: undefined, enabled: undefined });

    const layer = wired.layerArgs();
    expect(layer.replaceModule).toBe(wired.served.replaceModule);
    expect(layer).not.toHaveProperty("addModule");
    expect(layer).not.toHaveProperty("removeModule");
    expect(wired.watchPanel).not.toHaveBeenCalled();
  });

  it("stops what it started", () => {
    const wired = setup({ follow: undefined, enabled: undefined });
    wired.stop();
    expect(wired.stopLayer).toHaveBeenCalledOnce();
  });
});

describe("when the panel's choice is followed", () => {
  it("hands the layer watcher both ways to change the set of modules", () => {
    const layer = setup({ follow: true, enabled: ["alpha"] }).layerArgs();
    expect(layer.addModule).toBeTypeOf("function");
    expect(layer.removeModule).toBeTypeOf("function");
  });

  it("hands the panel watcher the means to apply the external MCP servers, with what is running now", () => {
    const setMcpServers = vi.fn(async () => undefined);
    const watchPanel = vi.fn(() => () => undefined);
    followLayerAndPanel({
      served: { ...setup({ follow: true, enabled: ["alpha"] }).served, setMcpServers },
      adapters: [adapter("alpha")],
      loadedEntries: new Map([["alpha", entry]]),
      follow: true,
      enabled: ["alpha"],
      since: undefined,
      thirdPartyConsent: {},
      mcpServers: {},
      logger: createLogger("error", "test"),
      watchers: { watchLayer: vi.fn(() => () => undefined), watchPanel } as unknown as Watchers,
    });
    const args = (watchPanel.mock.calls[0] as unknown as [Parameters<Watchers["watchPanel"]>[0]])[0];
    expect(args.setMcpServers).toBe(setMcpServers);
    expect(args.mcpServers).toEqual({});
  });

  it("hands the panel watcher the means to apply the permissions, with what is served now", () => {
    const policy = DENY_EVERYTHING;
    const wired = setup({ follow: true, enabled: ["alpha"], permissions: policy });

    expect(wired.panelArgs().setPermissions).toBe(wired.served.setPermissions);
    expect(wired.panelArgs().permissions).toBe(policy);
  });

  it("keeps the set the panel selects from in step with what the server loaded", async () => {
    const wired = setup({ follow: true, enabled: ["alpha"] });
    const installed = wired.panelArgs().installed as () => readonly string[];
    expect(installed()).toEqual(["alpha"]);

    await wired.layerArgs().addModule?.("beta", adapter("beta"));
    expect(wired.served.addModule).toHaveBeenCalledOnce();
    expect(installed()).toEqual(["alpha", "beta"]);

    await wired.layerArgs().removeModule?.("beta");
    expect(wired.served.removeModule).toHaveBeenCalledWith("beta");
    expect(installed()).toEqual(["alpha"]);
  });

  it("never switches a connector the layer added on by itself when the panel has recorded no choice", async () => {
    const wired = setup({ follow: true, enabled: ["alpha"] });
    const whenNoChoice = wired.panelArgs().whenNoChoice as () => readonly string[];
    expect(whenNoChoice()).toEqual(["alpha"]);

    await wired.layerArgs().addModule?.("beta", adapter("beta"));
    // Listed, so a choice can select it; but not part of what runs without one.
    expect((wired.panelArgs().installed as () => readonly string[])()).toEqual(["alpha", "beta"]);
    expect(whenNoChoice()).toEqual(["alpha"]);

    await wired.layerArgs().removeModule?.("beta");
    await wired.layerArgs().addModule?.("beta", adapter("beta"));
    expect(whenNoChoice()).toEqual(["alpha"]);
  });

  it("keeps a connector that lives only in the layer off after a restart too, when no choice is recorded", () => {
    const layerEntry: AdapterEntry = { source: "layer", path: "/l/index.js", version: "1.0.0", layerOnly: true };
    const wired = setup({
      follow: true,
      enabled: ["alpha"],
      adapters: [adapter("alpha"), adapter("beta")],
      loaded: new Map<string, AdapterEntry>([["alpha", entry], ["beta", layerEntry]]),
    });
    expect((wired.panelArgs().whenNoChoice as () => readonly string[])()).toEqual(["alpha"]);
  });

  it("does not list a module the server refused to add", async () => {
    const wired = setup({ follow: true, enabled: ["alpha"] });
    vi.mocked(wired.served.addModule).mockRejectedValueOnce(new Error("refused"));

    await expect(wired.layerArgs().addModule?.("beta", adapter("beta"))).rejects.toThrow("refused");

    expect((wired.panelArgs().installed as () => readonly string[])()).toEqual(["alpha"]);
  });

  it("passes the panel watcher the server's switches and stops both watchers", () => {
    const wired = setup({ follow: true, enabled: ["alpha"] });
    expect(wired.panelArgs()).toMatchObject({ applied: ["alpha"], setEnabled: wired.served.setEnabled });
    wired.stop();
    expect(wired.stopLayer).toHaveBeenCalledOnce();
    expect(wired.stopPanel).toHaveBeenCalledOnce();
  });
});
