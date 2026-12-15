import { describe, expect, it } from "vitest";
import { MCP_CATALOG, catalogEntry } from "./mcp-catalog.js";
import { ENV_NAME, EXACT_VERSION, PACKAGE_NAME, SERVER_ID, catalogBody, catalogForm } from "./mcp-types.js";

/** The guard that keeps a hand-edited catalog from shipping a malformed pin. */
describe("the MCP catalog", () => {
  it("is not empty and has unique ids", () => {
    expect(MCP_CATALOG.length).toBeGreaterThan(0);
    expect(new Set(MCP_CATALOG.map((entry) => entry.id)).size).toBe(MCP_CATALOG.length);
  });

  it("includes Dokploy, pinned", () => {
    const dokploy = catalogEntry("dokploy");
    expect(dokploy?.package).toBe("@dokploy/mcp");
    expect(dokploy?.version).toBe("0.30.7");
  });

  it("starts Sentry with its smallest tool set and its telemetry off", () => {
    const values = catalogForm(catalogEntry("sentry")!).values;
    expect(values["MCP_SKILLS"]).toBe("inspect");
    expect(values["SENTRY_CLI_NO_TELEMETRY"]).toBe("1");
  });

  it("leaves Sentry's URL out when it is empty, so the program uses sentry.io", () => {
    const entry = catalogEntry("sentry")!;
    const form = catalogForm(entry);
    form.values["SENTRY_AUTH_TOKEN"] = "token-1";
    expect(catalogBody(form, entry)["env"]).toEqual({
      SENTRY_AUTH_TOKEN: { secretValue: "token-1" },
      MCP_SKILLS: { value: "inspect" },
      SENTRY_CLI_NO_TELEMETRY: { value: "1" },
    });
  });

  it("offers Brave's place search, whose definition is huge, only in the full set", () => {
    const field = catalogEntry("brave-search")!.env.find((candidate) => candidate.name === "BRAVE_MCP_ENABLED_TOOLS")!;
    const sets = field.options!.map((option) => option.value.split(" "));
    expect(sets.map((set) => set.length)).toEqual([3, 8, 9]);
    expect(sets.map((set) => set.includes("brave_place_search"))).toEqual([false, false, true]);
    for (const set of sets) expect(new Set(set).size).toBe(set.length);
  });

  for (const entry of MCP_CATALOG) {
    describe(entry.id, () => {
      it("has an id the add form accepts, and a package name", () => {
        expect(entry.id).toMatch(SERVER_ID);
        expect(entry.package).toMatch(PACKAGE_NAME);
      });
      it("pins an exact version and a sha512 integrity", () => {
        expect(entry.version).toMatch(EXACT_VERSION);
        expect(entry.integrity).toMatch(/^sha512-[A-Za-z0-9+/]+=*$/);
      });
      it("has a title, a source URL and a description in both languages", () => {
        expect(entry.title).not.toBe("");
        expect(entry.source).toMatch(/^https:\/\//);
        expect(entry.description.en).not.toBe("");
        expect(entry.description.es).not.toBe("");
      });
      it("has unique env names the form accepts", () => {
        const names = entry.env.map((field) => field.name);
        expect(new Set(names).size).toBe(names.length);
        for (const name of names) expect(name).toMatch(ENV_NAME);
      });
      it("labels and hints every field in both languages", () => {
        for (const field of entry.env) {
          for (const text of [field.label, field.hint]) {
            expect(text.en.trim()).not.toBe("");
            expect(text.es.trim()).not.toBe("");
          }
        }
      });
      it("gives no default to a required field", () => {
        for (const field of entry.env) {
          if (field.required) expect(field.default).toBeUndefined();
        }
      });
      it("offers a closed list only with distinct, labelled values that include the default", () => {
        for (const field of entry.env) {
          if (field.options === undefined) continue;
          expect(field.kind).toBe("plain");
          const values = field.options.map((option) => option.value);
          expect(new Set(values).size).toBe(values.length);
          if (field.default !== undefined) expect(values).toContain(field.default);
          for (const option of field.options) {
            expect(option.label.en.trim()).not.toBe("");
            expect(option.label.es.trim()).not.toBe("");
          }
        }
      });
    });
  }
});
