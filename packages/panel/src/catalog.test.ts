import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readCatalog } from "./catalog.js";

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
  it("ships with the panel, listing what conduit cannot discover", () => {
    const shipped = readCatalog();

    // wallapop is the case that motivated this file: it exists in the project
    // and is built, but is not a dependency of where conduit runs, so
    // `conduit inspect` cannot see it and the catalogue never mentioned it.
    const wallapop = shipped.find((entry) => entry.id === "wallapop");
    expect(wallapop?.status).toBe("installable");
    expect(wallapop?.package).toBe("@conduit/adapter-wallapop");

    // And the two with no adapter at all are marked as such, so nothing offers
    // to add them.
    for (const id of ["lupa", "masmovil"]) {
      expect(shipped.find((entry) => entry.id === id)?.status, id).toBe("planned");
    }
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

  it("never lists a connector conduit can discover itself", () => {
    // Two sources describing one connector can disagree, and then the panel
    // shows a connector twice or shows a stale name. Installed adapters come
    // from `conduit inspect` alone.
    const ids = readCatalog().map((entry) => entry.id);

    expect(ids).not.toContain("mercadona");
    expect(ids).not.toContain("playtomic");
  });
});
