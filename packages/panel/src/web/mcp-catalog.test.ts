import { ADAPTER_CATEGORIES } from "@pontix/cli/dist/adapter-contract.js";
import { describe, expect, it } from "vitest";
import { MCP_CATALOG, askedFields, catalogEntry, type CatalogEntry } from "./mcp-catalog.js";
import { BIN_NAME, ENV_NAME, EXACT_VERSION, PACKAGE_NAME, SERVER_ID, catalogBody, catalogForm, headerSecretName, urlProblem } from "./mcp-types.js";

const MCP_HEADER_SECRET_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const RESERVED = ["host", "content-length", "content-type", "accept", "connection", "transfer-encoding", "mcp-session-id", "mcp-protocol-version", "last-event-id"];

function stdioEntry(id: string): Extract<CatalogEntry, { transport?: "stdio" }> {
  const entry = catalogEntry(id);
  if (entry === undefined || entry.transport === "http") throw new Error(`${id} is not a stdio entry`);
  return entry;
}

/** The guard that keeps a hand-edited catalog from shipping a malformed pin. */
describe("the MCP catalog", () => {
  it("is not empty and has unique ids", () => {
    expect(MCP_CATALOG.length).toBeGreaterThan(0);
    expect(new Set(MCP_CATALOG.map((entry) => entry.id)).size).toBe(MCP_CATALOG.length);
  });

  it("gives every entry a category the connectors know", () => {
    // The field is typed from core, but the page bundles only the type; this is what ties
    // the entries to the list the CLI contract enforces, so a chip always has a label.
    for (const entry of MCP_CATALOG) expect(ADAPTER_CATEGORIES, entry.id).toContain(entry.category);
  });

  it("files Dokploy under infrastructure and GitHub under developer", () => {
    expect(catalogEntry("dokploy")?.category).toBe("infrastructure");
    expect(catalogEntry("github")?.category).toBe("developer");
  });

  it("includes Dokploy, pinned", () => {
    const dokploy = catalogEntry("dokploy");
    expect(dokploy?.transport === "http" ? undefined : dokploy?.package).toBe("@dokploy/mcp");
    expect(dokploy?.transport === "http" ? undefined : dokploy?.version).toBe("0.30.7");
  });

  it("includes GitHub as a remote entry with a fixed address and toolsets", () => {
    const github = catalogEntry("github");
    expect(github?.transport).toBe("http");
    if (github?.transport !== "http") return;
    expect(github.url).toBe("https://api.githubcopilot.com/mcp/");
    expect(github.headers.find((header) => header.name === "X-MCP-Toolsets")?.value).toBe("repos,issues,pull_requests,users");
    expect(github.headers.map((header) => header.name.toLowerCase())).not.toContain("x-mcp-readonly");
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
    const field = stdioEntry("brave-search").env.find((candidate) => candidate.name === "BRAVE_MCP_ENABLED_TOOLS")!;
    const sets = field.options!.map((option) => option.value.split(" "));
    expect(sets.map((set) => set.length)).toEqual([3, 8, 9]);
    expect(sets.map((set) => set.includes("brave_place_search"))).toEqual([false, false, true]);
    for (const set of sets) expect(new Set(set).size).toBe(set.length);
  });

  describe("the Hostinger and Todoist entries", () => {
    const stdio = (id: string) => {
      const entry = catalogEntry(id);
      if (entry === undefined || entry.transport === "http") throw new Error(`${id} is not a stdio entry`);
      return entry;
    };

    it("run one of Hostinger's executables each, at one pinned release", () => {
      const bins = { "hostinger-dns": "hostinger-dns-mcp", "hostinger-domains": "hostinger-domains-mcp", "hostinger-vps": "hostinger-vps-mcp" };
      for (const [id, bin] of Object.entries(bins)) {
        const entry = stdio(id);
        expect([entry.package, entry.version, entry.bin]).toEqual(["@hostinger/mcp", "12.4.2", bin]);
        expect(entry.integrity).toBe("sha512-H1zONnhKjBWT2iLtQnckJ61DsS2Qu2VHOU6XYyLTaaGnTZsHuOavqLimKoJ7c28sd3aYrrnXUPBx0bGON07evA==");
      }
    });

    it("ask for the Hostinger token as the only, required, secret setting, never a deprecated name", () => {
      for (const id of ["hostinger-dns", "hostinger-domains", "hostinger-vps"]) {
        const { env } = stdio(id);
        expect(env).toHaveLength(1);
        expect(env[0]).toMatchObject({ name: "HOSTINGER_API_TOKEN", kind: "secret", required: true });
        expect(env.map((field) => field.name)).not.toContain("API_TOKEN");
        expect(env.map((field) => field.name)).not.toContain("APITOKEN");
      }
    });

    it("run Todoist's stdio executable with its key as the only setting", () => {
      const todoist = stdio("todoist");
      expect([todoist.package, todoist.version, todoist.bin]).toEqual(["@todoist/mcp", "26.1.0", "todoist-mcp"]);
      expect(todoist.integrity).toBe("sha512-d6DjI/pnyXJcAVuAm16APPRuVC9jV2kYISPHJrOhRcM1XvM3GZHpRRfyXVAOeTCVnN77Fs4YnImp3pvWUhVY9A==");
      expect(todoist.env).toHaveLength(1);
      expect(todoist.env[0]).toMatchObject({ name: "TODOIST_API_KEY", kind: "secret", required: true });
    });
  });

  for (const entry of MCP_CATALOG) {
    if (entry.transport === "http") {
      describe(entry.id, () => {
        it("has an id the add form accepts, a title, a source and both languages", () => {
          expect(entry.id).toMatch(SERVER_ID);
          expect(entry.title).not.toBe("");
          expect(entry.source).toMatch(/^https:\/\//);
          expect(entry.description.en).not.toBe("");
          expect(entry.description.es).not.toBe("");
        });
        it("has an address the server accepts", () => {
          expect(urlProblem(entry.url)).toBeUndefined();
          expect(entry.url).toMatch(/^https:\/\//);
        });
        it("has unique headers that are allowed, with storable secret names and non-empty fixed values", () => {
          const names = entry.headers.map((header) => header.name.toLowerCase());
          expect(new Set(names).size).toBe(names.length);
          for (const header of entry.headers) {
            expect(RESERVED).not.toContain(header.name.toLowerCase());
            for (const text of [header.label, header.hint]) {
              expect(text.en.trim()).not.toBe("");
              expect(text.es.trim()).not.toBe("");
            }
            if (header.kind === "secret") {
              expect(headerSecretName(header.name)).toMatch(MCP_HEADER_SECRET_NAME);
              expect(header.value).toBeUndefined();
            } else {
              expect((header.value ?? "").trim()).not.toBe("");
              expect(header.prefix).toBeUndefined();
            }
          }
          expect(askedFields(entry).every((field) => field.kind === "secret")).toBe(true);
        });
      });
      continue;
    }
    describe(entry.id, () => {
      it("has an id the add form accepts, and a package name", () => {
        expect(entry.id).toMatch(SERVER_ID);
        expect(entry.package).toMatch(PACKAGE_NAME);
      });
      it("pins an exact version and a sha512 integrity", () => {
        expect(entry.version).toMatch(EXACT_VERSION);
        expect(entry.integrity).toMatch(/^sha512-[A-Za-z0-9+/]+=*$/);
      });
      it("names a bin the server accepts, when it names one", () => {
        if (entry.bin !== undefined) expect(entry.bin).toMatch(BIN_NAME);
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
