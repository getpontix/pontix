import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ID } from "./config.js";

/**
 * The connectors this project knows about but conduit has not discovered.
 *
 * A JSON file rather than a table in the page, for the same reason the icons
 * live in a directory: adding a connector must mean adding an entry, never
 * editing the panel. Anything conduit *can* discover comes from
 * `conduit inspect` and is deliberately absent here, so no connector is
 * described twice by two sources that can disagree.
 */
export interface CatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  /**
   * `installable` — the package exists in this project but is not a dependency
   * of wherever conduit runs, so it is one `pnpm add` away.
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
