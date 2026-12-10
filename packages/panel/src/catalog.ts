import type { NoVersionReason } from "./compatible-version.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ID } from "./config.js";
import type { OfficialConnector } from "./updates.js";

/**
 * The connectors this project knows about but pontix has not discovered.
 *
 * A JSON file rather than a table in the page, for the same reason the icons
 * live in a directory: adding a connector must mean adding an entry, never
 * editing the panel. Anything pontix *can* discover comes from
 * `pontix inspect` and is deliberately absent here, so no connector is
 * described twice by two sources that can disagree.
 */
export interface CatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  /**
   * `installable` — the package exists in this project but is not a dependency
   * of wherever pontix runs, so it is one `pnpm add` away.
   * `planned` — the requests were captured and no adapter has been written, so
   * there is nothing to add and the panel must not pretend otherwise.
   */
  readonly status: "installable" | "planned";
  /** The package to add. Present exactly when the status is `installable`. */
  readonly package?: string;
  /** Sampled brand colours, used only until real artwork is supplied. */
  readonly brand?: Record<string, string>;
}

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * Reads the catalogue, and never takes the panel down over it.
 *
 * A hand-edited registry is exactly the kind of file that arrives malformed, and
 * a broken entry must cost that entry rather than the whole panel.
 */
export function readCatalog(path = join(HERE, "..", "catalog.json")): CatalogEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return [];
  }

  const listed = (parsed as { connectors?: unknown }).connectors;
  if (!Array.isArray(listed)) return [];

  return listed.filter((entry): entry is CatalogEntry => {
    if (typeof entry !== "object" || entry === null) return false;
    const candidate = entry as Partial<CatalogEntry>;
    if (typeof candidate.id !== "string" || !ID.test(candidate.id)) return false;
    if (typeof candidate.name !== "string" || candidate.name === "") return false;
    if (typeof candidate.category !== "string" || candidate.category === "") return false;
    if (candidate.status !== "installable" && candidate.status !== "planned") return false;
    // An installable entry with no package name cannot be acted on, and would
    // render a command with a hole in it.
    return candidate.status !== "installable" || typeof candidate.package === "string";
  });
}

/** How a connector that is not installed gets onto this host. */
export type InstallDescriptor =
  /** The panel runs a package manager when asked; `command` is what it would run. */
  | { readonly kind: "button"; readonly command: string }
  /**
   * A container is read-only, but its module layer is not: the panel downloads
   * `package@version`, verifies it exactly as it does an update, and the running
   * server picks it up live. No package manager runs, so there is no command.
   */
  | { readonly kind: "layer"; readonly package: string; readonly version: string }
  /** The layer is on but no version can be installed: the reason is shown, translated, in the row. */
  | { readonly kind: "unfit"; readonly reason: NoVersionReason }
  /** The panel will not run it (checkout, yarn, unknown layout); the operator does. */
  | { readonly kind: "manual"; readonly reason: string; readonly message?: string; readonly command?: string };

/** A catalogue entry as `GET /api/catalog` answers it: the bundled shape plus what is live. */
export interface CatalogItem extends CatalogEntry {
  /** The registry's `latest` release, when the entry is live. */
  readonly version?: string;
  readonly description?: string;
  /** `pontix.descriptions`, by locale; the tile prefers these to `description`. */
  readonly descriptions?: Readonly<Record<string, string>>;
  readonly installed: boolean;
  /** Absent when there is nothing to do: installed, or planned with no adapter yet. */
  readonly install?: InstallDescriptor;
}

/**
 * Live registry entries over the bundled file, matched by id.
 *
 * The registry wins for what it knows (version, description, name, category);
 * the bundled entry keeps what only it has (brand colours) and is the whole
 * answer when the registry could not be asked. A live entry is installable by
 * definition: it is published.
 */
export function mergeCatalog(
  bundled: readonly CatalogEntry[],
  live: readonly OfficialConnector[] | null,
  installedIds: ReadonlySet<string>,
): CatalogItem[] {
  const byId = new Map<string, CatalogItem>();
  for (const entry of bundled) byId.set(entry.id, { ...entry, installed: installedIds.has(entry.id) });
  for (const connector of live ?? []) {
    const known = byId.get(connector.id);
    byId.set(connector.id, {
      ...(known ?? {}),
      id: connector.id,
      name: connector.displayName ?? known?.name ?? connector.id,
      category: connector.category ?? known?.category ?? "other",
      status: "installable",
      package: connector.package,
      version: connector.version,
      description: connector.description,
      ...(connector.descriptions === undefined ? {} : { descriptions: connector.descriptions }),
      installed: installedIds.has(connector.id),
    });
  }
  return [...byId.values()];
}
