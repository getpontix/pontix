import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mergeCatalog, readCatalog, type CatalogEntry } from "./catalog.js";

/**
 * The registry is hand-edited, which is exactly the kind of file that arrives
 * malformed. A bad entry must cost that entry, never the panel.
 */
let dir: string;
const write = (value: unknown) => {
  const path = join(dir, "catalog.json");
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
  return path;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conduit-catalog-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the connector registry", () => {
  it("ships with the panel, listing what pontix cannot discover", () => {
    const shipped = readCatalog();

    // wallapop is the case that motivated this file: it exists in the project
    // and is built, but is not a dependency of where pontix runs, so
    // `pontix inspect` cannot see it and the catalogue never mentioned it.
    const wallapop = shipped.find((entry) => entry.id === "wallapop");
    expect(wallapop?.status).toBe("installable");
    expect(wallapop?.package).toBe("@pontix/adapter-wallapop");

    // A connector with no adapter is somebody's research, not something a user
    // can add: the shipped catalogue lists none.
    expect(shipped.filter((entry) => entry.status === "planned")).toEqual([]);
  });

  it("drops a malformed entry and keeps the rest", () => {
    const path = write({
      connectors: [
        { id: "good", name: "Good", category: "other", status: "planned" },
        { id: "NoCaps", name: "Bad id", category: "other", status: "planned" },
        { id: "no-name", name: "", category: "other", status: "planned" },
        { id: "no-status", name: "No status", category: "other" },
        { id: "bad-status", name: "Bad", category: "other", status: "coming-soon" },
        // Installable with nothing to install would render a command with a
        // hole in it.
        { id: "no-package", name: "No package", category: "other", status: "installable" },
        "not an object",
      ],
    });

    expect(readCatalog(path).map((entry) => entry.id)).toEqual(["good"]);
  });

  it("survives a file that is missing, empty or not JSON", () => {
    expect(readCatalog(join(dir, "absent.json"))).toEqual([]);
    expect(readCatalog(write("{ not json"))).toEqual([]);
    expect(readCatalog(write({}))).toEqual([]);
    expect(readCatalog(write({ connectors: "nope" }))).toEqual([]);
  });

  it("never lists a connector pontix can discover itself", () => {
    // Two sources describing one connector can disagree, and then the panel
    // shows a connector twice or shows a stale name. Installed adapters come
    // from `pontix inspect` alone.
    const ids = readCatalog().map((entry) => entry.id);

    expect(ids).not.toContain("mercadona");
    expect(ids).not.toContain("playtomic");
  });
});

describe("mergeCatalog", () => {
  const bundled: CatalogEntry[] = [
    { id: "alpha", name: "Alpha", category: "other", status: "installable", package: "@pontix/adapter-alpha", brand: { bg: "#fff" } },
    { id: "later", name: "Later", category: "other", status: "planned" },
  ];

  it("is the bundled catalogue when the registry is unknown", () => {
    const merged = mergeCatalog(bundled, null, new Set(["alpha"]));

    expect(merged.map((entry) => [entry.id, entry.installed])).toEqual([["alpha", true], ["later", false]]);
    expect(merged[0]).not.toHaveProperty("version");
  });

  it("carries a live entry's localized descriptions onto the item", () => {
    const merged = mergeCatalog(
      bundled,
      [
        { id: "alpha", package: "@pontix/adapter-alpha", version: "2.0.0", description: "d", descriptions: { es: "Hola." } },
        { id: "fresh", package: "@pontix/adapter-fresh", version: "1.0.0", description: "new" },
      ],
      new Set(),
    );
    expect(merged.find((entry) => entry.id === "alpha")?.descriptions).toEqual({ es: "Hola." });
    expect(merged.find((entry) => entry.id === "fresh")).not.toHaveProperty("descriptions");
  });

  it("lets a live entry win for what it knows, and keeps the bundled brand", () => {
    const merged = mergeCatalog(
      bundled,
      [
        { id: "alpha", package: "@pontix/adapter-alpha", version: "2.0.0", description: "d", displayName: "Alpha Live", category: "food" },
        { id: "fresh", package: "@pontix/adapter-fresh", version: "1.0.0", description: "new" },
        { id: "later", package: "@pontix/adapter-later", version: "0.1.0", description: "shipped" },
      ],
      new Set(),
    );

    expect(merged.find((entry) => entry.id === "alpha")).toMatchObject({ name: "Alpha Live", category: "food", version: "2.0.0", brand: { bg: "#fff" } });
    expect(merged.find((entry) => entry.id === "fresh")).toMatchObject({ name: "fresh", category: "other", status: "installable" });
    // A planned entry that got published is installable now.
    expect(merged.find((entry) => entry.id === "later")?.status).toBe("installable");
  });
});
