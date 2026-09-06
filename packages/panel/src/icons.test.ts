import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findIcon, listIcons } from "./icons.js";

/**
 * `findIcon` joins a caller-supplied name to a path, so it validates the name
 * itself rather than trusting the route that happens to call it today. These
 * tests exercise it directly: the HTTP route rejects a traversal on its own, so
 * a test that only goes through the route passes even with this guard deleted.
 */
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conduit-icons-"));
  mkdirSync(join(dir, "icons"), { recursive: true });
  writeFileSync(join(dir, "icons", "lupa.png"), Buffer.from("89504e470d0a1a0a", "hex"));
  writeFileSync(join(dir, "icons", "playtomic.svg"), "<svg/>");
  // A file the panel must never hand out, one level above the icon directory.
  writeFileSync(join(dir, "secret.env"), "CONDUIT_MERCADONA_PASSWORD=hunter2\n");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("finding a connector's artwork", () => {
  it("finds a file named after the connector", () => {
    expect(findIcon(join(dir, "icons"), "lupa")?.contentType).toBe("image/png");
    expect(findIcon(join(dir, "icons"), "playtomic")?.contentType).toBe("image/svg+xml");
  });

  it("finds nothing for a connector with no file", () => {
    expect(findIcon(join(dir, "icons"), "mercadona")).toBeUndefined();
  });

  it("refuses any name that could climb out of the directory", () => {
    // The name is checked against the panel's identifier pattern, which admits
    // no dot and no separator, so a traversal cannot be spelled. Asserted here
    // rather than through the route, because the route's own pattern would hide
    // the loss of this check.
    for (const name of [
      "../secret",
      "../../secret",
      "..",
      ".",
      "./lupa",
      "icons/lupa",
      "lupa/../../secret",
      "/etc/passwd",
      "lupa.png",
      "LUPA",
      "",
    ]) {
      expect(findIcon(join(dir, "icons"), name), name).toBeUndefined();
    }
  });

  it("refuses a file type the browser should not be handed", () => {
    writeFileSync(join(dir, "icons", "wallapop.html"), "<script>alert(1)</script>");

    // Only image types are served. An HTML file under an image URL is a way to
    // get script onto this origin, which the CSP would otherwise permit.
    expect(findIcon(join(dir, "icons"), "wallapop")).toBeUndefined();
  });

  it("refuses a directory that happens to be named like a connector", () => {
    mkdirSync(join(dir, "icons", "mercadona.png"));

    expect(findIcon(join(dir, "icons"), "mercadona")).toBeUndefined();
  });

  it("lists only the connectors that actually have artwork", () => {
    expect(listIcons(join(dir, "icons"), ["mercadona", "lupa", "playtomic", "../secret"])).toEqual([
      "lupa",
      "playtomic",
    ]);
  });
});
