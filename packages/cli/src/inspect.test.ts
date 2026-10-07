import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);

/**
 * `conduit inspect` is a contract, not a convenience.
 *
 * The panel reads it to list connectors and never imports adapter code, so a
 * field silently dropped here becomes a blank label there — and the panel's own
 * tests cannot catch it, because they run against a stand-in CLI.
 */
describe("conduit inspect", () => {
  it("declares every field a catalogue needs, for every installed adapter", async () => {
    const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
    const parsed = JSON.parse(stdout) as {
      modules: { id: string; displayName: string; homepage: string; sourceKind: string; category: string }[];
    };

    expect(parsed.modules.length).toBeGreaterThan(0);
    for (const module of parsed.modules) {
      for (const field of ["id", "displayName", "homepage", "sourceKind", "category"] as const) {
        // A category is what lets the panel group connectors without keeping its
        // own table of service ids, which was the defect this replaced.
        expect(module[field], `${module.id}.${field}`).toBeTruthy();
      }
    }
  });

  it("reports each adapter's own declared category", async () => {
    const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
    const byId = new Map(
      (JSON.parse(stdout) as { modules: { id: string; category: string }[] }).modules.map((m) => [
        m.id,
        m.category,
      ]),
    );

    expect(byId.get("mercadona")).toBe("supermarket");
    expect(byId.get("playtomic")).toBe("sport");
  });

  it("reports the country a connector declares, and omits the one that has none", async () => {
    const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
    const byId = new Map(
      (JSON.parse(stdout) as { modules: { id: string; country?: string }[] }).modules.map((m) => [
        m.id,
        m,
      ]),
    );

    expect(byId.get("mercadona")?.country).toBe("ES");
    // Playtomic is one account and one API across a dozen countries. A missing
    // country is the declaration, so a catalogue that filters by one must not
    // read it as a field nobody filled in.
    expect(byId.get("playtomic")).not.toHaveProperty("country");
  });

  it("sees an adapter built in this repository and installed nowhere", async () => {
    // wallapop is built under `adapters/` and is not a dependency of the CLI.
    // Before the directory source existed it was invisible here, and the panel
    // could only report it as something to install.
    const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
    const modules = (JSON.parse(stdout) as { modules: { id: string; country?: string }[] }).modules;

    const wallapop = modules.find((module) => module.id === "wallapop");
    expect(wallapop?.country).toBe("ES");
  });
});
