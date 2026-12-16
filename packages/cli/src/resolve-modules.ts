import { createLogger, type Adapter, type AdapterSession, type LogLevel, type ParsedPermissions, type ThirdPartyConsent } from "@pontix/core";
import { permissionsAtStartup, readPanelChoice, readPermissions, readThirdPartyConsent, selectEnabled } from "./enabled.js";
import { discoverAdapterIds, installHint, loadAdapterEntry, moduleLayerDir, type AdapterEntry } from "./registry.js";
import { panelStamp } from "./watch-enabled.js";

/** Where modules are looked for; tests steer it, the CLI leaves it. */
export interface ModuleRoots {
  readonly discover?: () => string[];
  readonly layerDir?: () => string | undefined;
  readonly load?: typeof loadAdapterEntry;
}

/**
 * Whether the server may start with no module at all: only when a module layer
 * exists to add connectors while it runs. Without one an empty server could
 * never gain anything, so it stays a usage error.
 */
export function mayStartEmpty(where: ModuleRoots = {}): boolean {
  return (where.layerDir ?? moduleLayerDir)() !== undefined;
}

/**
 * Loads the modules, and says which of them to serve.
 *
 * Naming modules on the command line always wins — it is the escape hatch when
 * the panel is unavailable or wrong — and fixes the set for the life of the
 * process. Otherwise every installed module is loaded and the panel's choice
 * picks the ones to serve, now and as it changes: with no choice recorded,
 * everything installed outside the module layer runs, as it did before the
 * panel existed, and a connector that lives only in the layer stays off (the
 * panel records a choice at its first start, so in a container this is brief).
 * Loading is not
 * serving; a module that is switched off is imported and opens nothing.
 *
 * A module named explicitly and missing is a usage error. One that was merely
 * discovered and fails to import is a broken install, so it is reported and
 * skipped rather than taking the whole hub down with it.
 */
export async function resolveModules(
  named: readonly string[],
  logLevel: LogLevel,
  where: ModuleRoots = {},
): Promise<{
  adapters: Adapter<AdapterSession>[];
  /** The entrypoint each of them was imported from: what the layer's watcher compares against. */
  loadedEntries: ReadonlyMap<string, AdapterEntry>;
  /** Absent when every adapter loaded is to be served. */
  enabled?: readonly string[];
  /** Present when the panel's choice should be followed while serving. */
  follow?: true;
  /** The panel file's stamp from before it was read, so the watcher misses no change after it. */
  since?: string;
  /** What the panel recorded as allowed for tools that return other people's data. */
  thirdPartyConsent: ThirdPartyConsent;
  /** The control panel's rules for connectors, with whatever in them did not parse. Never absent: no file is no rules. */
  permissions: ParsedPermissions;
}> {
  if (named.length > 0) {
    // Not watched in this mode, so read once. Naming modules escapes the
    // panel's choice of modules, not its consent for what they return.
    const loaded = await Promise.all(named.map((id) => loadAdapterEntry(id)));
    return {
      adapters: loaded.map((one) => one.adapter),
      loadedEntries: new Map(named.map((id, index) => [id, loaded[index]!.entry])),
      thirdPartyConsent: readThirdPartyConsent(),
      permissions: readPermissions(),
    };
  }

  const discovered = (where.discover ?? discoverAdapterIds)();
  // With a module layer there is a way to get a connector without restarting:
  // the container image ships none, and the panel installs them from npm while
  // this server runs. Without one, an empty server could never gain anything.
  if (discovered.length === 0 && !mayStartEmpty(where)) {
    throw new Error(`No modules installed. Try: ${installHint("@pontix/adapter-duin")}`);
  }

  const logger = createLogger(logLevel, "pontix");
  const adapters: Adapter<AdapterSession>[] = [];
  const loadedEntries = new Map<string, AdapterEntry>();
  for (const id of discovered) {
    try {
      const loaded = await (where.load ?? loadAdapterEntry)(id);
      adapters.push(loaded.adapter);
      loadedEntries.set(id, loaded.entry);
    } catch (error) {
      logger.warn("skipping a module that could not be loaded", {
        module: id,
        problem: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Stamped before the read, and handed to the watcher: importing adapters and
  // starting modules take long enough for a switch to land in between.
  const since = panelStamp();
  // An empty choice is a choice: the server runs with `pontix_status` alone, so
  // that switching a module on in the panel is enough to bring it up.
  const choice = readPanelChoice();
  const enabled = selectEnabled(
    adapters.map((adapter) => adapter.id),
    choice.state === "chosen"
      ? choice.ids
      : // No choice recorded: everything installed outside the layer. A connector
        // that lives only in the module layer stays off until the panel enables it.
        adapters.map((adapter) => adapter.id).filter((id) => loadedEntries.get(id)?.layerOnly !== true),
  );
  if (enabled.length === 0) {
    logger.warn(
      discovered.length === 0
        ? "no connector is installed; install one from the control panel and it will start without a restart"
        : "no module is enabled; enable one in the control panel and it will start without a restart",
      { installed: discovered.join(", ") },
    );
  }
  return {
    adapters,
    loadedEntries,
    enabled,
    follow: true,
    since,
    thirdPartyConsent: choice.state === "chosen" ? choice.consent : {},
    permissions: permissionsAtStartup(choice),
  };
}
