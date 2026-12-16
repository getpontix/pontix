import type { Adapter, AdapterSession, McpServerConfig, PermissionPolicy, PermissionProblem, ThirdPartyConsent, createLogger } from "@pontix/core";
import type { AdapterEntry } from "./registry.js";
import { watchEnabled } from "./watch-enabled.js";
import { watchModuleLayer } from "./watch-layer.js";

/** What a running server offers to be changed while it serves. */
export interface Served {
  readonly setEnabled: (ids: readonly string[]) => Promise<void>;
  readonly setThirdPartyConsent: (consent: ThirdPartyConsent) => Promise<void>;
  readonly setPermissions: (policy: PermissionPolicy) => Promise<void>;
  readonly replaceModule: (id: string, adapter: Adapter<AdapterSession>) => Promise<void>;
  readonly addModule: (adapter: Adapter<AdapterSession>) => Promise<void>;
  readonly removeModule: (id: string) => Promise<void>;
  readonly setMcpServers?: (servers: Readonly<Record<string, McpServerConfig>>) => Promise<void>;
}

/** The two watchers; a test hands in recorders. */
export interface Watchers {
  readonly watchLayer: typeof watchModuleLayer;
  readonly watchPanel: typeof watchEnabled;
}

/**
 * Starts what keeps a running server in step with the module layer and the
 * panel, and returns the function that stops it.
 *
 * - Replacing the code of a loaded module follows the layer whatever the panel's
 *   choice: even modules named on the command line run the layer's newer version
 *   when the process starts, so they follow it while it runs too.
 * - Adding and removing connectors, and the panel's switches, are followed only
 *   when `follow` is set, that is when no module was named: naming modules is the
 *   escape hatch from the panel and fixes the set for the life of the process.
 *   Then the set of modules the panel's choice can select from is kept in step
 *   with what the server really has, so a connector the layer adds can be
 *   switched on and one it removes stops being selectable.
 */
export function followLayerAndPanel(args: {
  readonly served: Served;
  /** The modules the server loaded at start. */
  readonly adapters: readonly Adapter<AdapterSession>[];
  /** The entry each of them was imported from. */
  readonly loadedEntries: ReadonlyMap<string, AdapterEntry>;
  readonly follow: true | undefined;
  /** What is being served now; present exactly when the panel's choice is followed. */
  readonly enabled: readonly string[] | undefined;
  readonly since: string | undefined;
  readonly thirdPartyConsent: ThirdPartyConsent;
  /** The permissions being served now. Absent means none. */
  readonly permissions?: PermissionPolicy;
  /** What did not parse in it, already logged at start. */
  readonly permissionProblems?: readonly PermissionProblem[];
  /** The external MCP servers being run now. */
  readonly mcpServers?: Readonly<Record<string, McpServerConfig>>;
  readonly logger: ReturnType<typeof createLogger>;
  readonly watchers?: Watchers;
}): () => void {
  const { served, follow, enabled, since } = args;
  const { watchLayer, watchPanel } = args.watchers ?? { watchLayer: watchModuleLayer, watchPanel: watchEnabled };
  const installed = new Set(args.adapters.map((adapter) => adapter.id));
  // Every connector that lives only in the module layer, loaded at start or added
  // while serving. With no panel choice recorded the server runs the rest, and
  // these stay off until the panel enables them: installing a connector never
  // enables it by itself.
  const layerOnly = new Set([...args.loadedEntries].filter(([, loadedEntry]) => loadedEntry.layerOnly === true).map(([id]) => id));
  const followsLayerMembership = follow !== undefined && enabled !== undefined;

  const stopLayer = watchLayer({
    loaded: args.loadedEntries,
    replaceModule: served.replaceModule,
    ...(followsLayerMembership
      ? {
          addModule: async (id: string, adapter: Adapter<AdapterSession>) => {
            await served.addModule(adapter);
            installed.add(id);
            layerOnly.add(id);
          },
          removeModule: async (id: string) => {
            await served.removeModule(id);
            installed.delete(id);
            layerOnly.delete(id);
          },
        }
      : {}),
    logger: args.logger,
  });
  const stopPanel = followsLayerMembership
    ? watchPanel({
        installed: () => [...installed],
        whenNoChoice: () => [...installed].filter((id) => !layerOnly.has(id)),
        applied: enabled,
        ...(since === undefined ? {} : { since }),
        setEnabled: served.setEnabled,
        thirdPartyConsent: args.thirdPartyConsent,
        setThirdPartyConsent: served.setThirdPartyConsent,
        ...(args.permissions === undefined ? {} : { permissions: args.permissions }),
        setPermissions: served.setPermissions,
        ...(args.permissionProblems === undefined ? {} : { permissionProblems: args.permissionProblems }),
        ...(served.setMcpServers === undefined ? {} : { setMcpServers: served.setMcpServers, mcpServers: args.mcpServers ?? {} }),
        logger: args.logger,
      })
    : () => undefined;
  return () => {
    stopLayer();
    stopPanel();
  };
}
