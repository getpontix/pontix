import { describe, expect, it, vi } from "vitest";
import type { McpApi, McpResult } from "./mcp-api.js";
import { createMcpController, refusalText, testFailureText } from "./mcp-controller.js";
import { LOCALES } from "./i18n.js";
import { emptyState, stringsFor, type AppState } from "./state.js";
import { MCP_CATALOG, type StdioCatalogEntry } from "./mcp-catalog.js";
import {
  addBody,
  catalogInstalled,
  catalogBody,
  catalogForm,
  editBody,
  editForm,
  needsAck,
  runsNewCode,
  urlProblem,
  groupCount,
  newForm,
  newPicker,
  newRow,
  pickerSummary,
  toolGroups,
  validateForm,
  type McpListAnswer,
  type McpServerView,
  type TestedTool,
} from "./mcp-types.js";
import { activityView, sourceBadge } from "./views/activity.js";
import { mcpCatalogResults, mcpDialogMarkup, mcpView } from "./views/mcp.js";
import { fold, matchesQuery, searchBox } from "./views/catalog-search.js";
import { navMarkup } from "./views/nav.js";

const SERVER: McpServerView = {
  id: "docs",
  enabled: true,
  transport: "stdio",
  tools: {},
  package: "@acme/docs-mcp",
  version: "1.2.3",
  env: { TOKEN: { kind: "secret", set: true }, MODE: { kind: "value", value: "fast" } },
  status: { state: "ready", tools: ["a"], toolCount: 3, needsConsent: ["delete_all"] },
};

const LIST: McpListAnswer = {
  canStore: true,
  runtime: { reported: true, running: true },
  servers: [SERVER, { ...SERVER, id: "off", enabled: false, status: { state: "unavailable", problem: "<b>boom</b>", tools: [], toolCount: 0, needsConsent: [] } }],
  invalid: [{ id: "broken", reason: "bad version" }],
};

function tool(over: Partial<TestedTool> & { name: string }): TestedTool {
  return { inputSchema: {}, annotations: {}, fingerprint: `fp-${over.name}`, access: "read-only", destructive: false, enabled: false, consented: false, ...over } as TestedTool;
}

const TOOLS = [
  tool({ name: "read_a", enabled: true, title: "Read A" }),
  tool({ name: "write_b", access: "writes", annotations: { readOnlyHint: false }, description: "<script>alert(1)</script><img src=x onerror=alert(2)>" }),
];

function stateWith(list: McpListAnswer | null = LIST, locale: "en" | "es" = "en"): AppState {
  const state = emptyState(locale);
  state.section = "mcp";
  state.mcp.list = list;
  return state;
}

describe("mcp list view", () => {
  it("shows ids, package@version, state, tool count and what needs confirmation", () => {
    const html = mcpView(stateWith());
    expect(html).toContain("@acme/docs-mcp@1.2.3");
    expect(html).toContain("Ready");
    expect(html).toContain("3 tools");
    expect(html).toContain("delete_all");
    expect(html).toContain("Unavailable");
    expect(html).toContain("&lt;b&gt;boom&lt;/b&gt;");
    expect(html).not.toContain("<b>boom</b>");
  });
  it("shows invalid entries with their reason and a Remove", () => {
    const html = mcpView(stateWith());
    expect(html).toContain('data-mcp-invalid="broken"');
    expect(html).toContain("bad version");
  });
  it("says status is not available when the runtime has not reported", () => {
    const html = mcpView(stateWith({ ...LIST, runtime: { reported: false } }));
    expect(html).toContain("Live status is not available yet");
  });
  it("never carries a secret value, only set / not set", () => {
    const secret = { ...SERVER, env: { TOKEN: { kind: "secret" as const, set: true } } };
    const state = stateWith({ ...LIST, servers: [secret] });
    state.mcp.form = editForm(secret);
    const html = mcpView(state);
    expect(html).toContain(">set<");
    expect(html).not.toMatch(/type="password"[^>]*value="[^"]+"/);
  });
  it("has the explainer and the not-a-sandbox line", () => {
    const html = mcpView(stateWith());
    expect(html).toContain("not a sandbox");
  });
  it("appears in the nav", () => {
    expect(navMarkup(stateWith())).toContain('data-go="mcp"');
  });
});

describe("catalog category chips", () => {
  it("renders All and one chip per category in use, with counts", () => {
    const html = mcpView(stateWith());
    // Counted from the catalog itself, so adding an entry does not break this test.
    const counts = new Map<string, number>();
    for (const entry of MCP_CATALOG) counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
    expect(html).toMatch(new RegExp(`data-mcp-cat-filter="" aria-pressed="true"[^>]*>All<span class="n">${MCP_CATALOG.length}</span>`));
    for (const [category, count] of counts) {
      expect(html).toMatch(new RegExp(`data-mcp-cat-filter="${category}" aria-pressed="false"[^>]*>${category}<span class="n">${count}</span>`));
    }
    // A category no entry uses gets no chip; transport is a connector category only.
    expect(counts.has("transport")).toBe(false);
    expect(html).not.toContain('data-mcp-cat-filter="transport"');
    expect(html).toContain('role="group"');
  });

  it("labels the chips in the panel's language", () => {
    expect(mcpView(stateWith(LIST, "es"))).toMatch(/data-mcp-cat-filter="infrastructure"[^>]*>infraestructura</);
  });

  it("narrows the catalog entries and says which chip is pressed", () => {
    const state = stateWith();
    state.mcp.category = "developer";
    const html = mcpView(state);
    expect(html).toContain('data-mcp-entry="github"');
    expect(html).not.toContain('data-mcp-entry="dokploy"');
    expect(html).toMatch(/data-mcp-cat-filter="developer" aria-pressed="true"/);
    expect(html).toMatch(/data-mcp-cat-filter="" aria-pressed="false"/);
    // Only the catalog narrows: Custom stays, and so do the installed servers.
    expect(html).toContain("data-mcp-entry-custom");
    expect(html).toContain("@acme/docs-mcp@1.2.3");
  });

  it("reads a category with no entries as All", () => {
    const state = stateWith();
    state.mcp.category = "transport";
    const html = mcpView(state);
    for (const entry of MCP_CATALOG) expect(html).toContain(`data-mcp-entry="${entry.id}"`);
    expect(html).toMatch(/data-mcp-cat-filter="" aria-pressed="true"/);
  });
});

describe("catalog search", () => {
  const stdio = MCP_CATALOG.find((entry): entry is StdioCatalogEntry => entry.transport !== "http");
  const remote = MCP_CATALOG.find((entry) => entry.transport === "http");
  const entryIds = (html: string): string[] => [...html.matchAll(/data-mcp-entry="([^"]+)"/g)].map((match) => match[1] ?? "");
  const searching = (query: string, locale: "en" | "es" = "en"): AppState => {
    const state = stateWith(LIST, locale);
    state.mcp.query = query;
    return state;
  };

  it("draws a labelled search box above the chips", () => {
    const html = mcpView(stateWith());
    expect(html).toContain('<label for="mcp-catalog-search">Search the catalog</label>');
    expect(html).toContain('<input id="mcp-catalog-search" type="search" autocomplete="off" spellcheck="false"');
    expect(html.indexOf("mcp-catalog-search")).toBeLessThan(html.indexOf("data-mcp-cat-filter"));
    expect(mcpView(searching("docs"))).toContain('value="docs"');
  });

  it("finds an entry by title, by description, by id and by package", () => {
    expect(stdio).toBeDefined();
    if (stdio === undefined) return;
    for (const query of [stdio.title, stdio.id, stdio.package, stdio.description.en.split(" ")[0] ?? ""]) {
      expect(entryIds(mcpCatalogResults(searching(query)))).toContain(stdio.id);
    }
    // The description is matched in the panel's language, not in English.
    expect(entryIds(mcpCatalogResults(searching(stdio.description.es, "es")))).toContain(stdio.id);
  });

  it("finds a remote entry by its address", () => {
    expect(remote).toBeDefined();
    if (remote === undefined) return;
    expect(entryIds(mcpCatalogResults(searching(new URL(remote.url).host)))).toContain(remote.id);
  });

  it("ignores case and accents on both sides", () => {
    const first = MCP_CATALOG[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    expect(entryIds(mcpCatalogResults(searching(first.title.toUpperCase())))).toContain(first.id);
    // An accent typed into the query still finds the plain title.
    const accented = first.title.replace(/[aeiou]/i, (vowel) => `${vowel}\u0301`);
    expect(entryIds(mcpCatalogResults(searching(accented)))).toContain(first.id);
    expect(fold("Búsqueda ÁÉÍÓÚ ñ")).toBe("busqueda aeiou n");
    expect(matchesQuery(["Búsqueda"], "BUSQUEDA")).toBe(true);
    expect(matchesQuery(["Busqueda"], "búsqueda")).toBe(true);
    expect(matchesQuery(["Busqueda"], "  ")).toBe(true);
    expect(matchesQuery(["Busqueda"], "otra")).toBe(false);
  });

  it("counts the chips from the matches only, and the chosen chip narrows further", () => {
    const first = MCP_CATALOG[0];
    if (first === undefined) return;
    const query = first.title.toLowerCase();
    const matching = MCP_CATALOG.filter((entry) => entry.title.toLowerCase().includes(query));
    const html = mcpCatalogResults(searching(query));
    expect(html).toMatch(new RegExp(`data-mcp-cat-filter="" aria-pressed="true"[^>]*>All<span class="n">${matching.length}</span>`));
    // Every category still has its chip, with zero when the search left none of it.
    for (const category of new Set(MCP_CATALOG.map((entry) => entry.category))) {
      const count = matching.filter((entry) => entry.category === category).length;
      expect(html).toMatch(new RegExp(`data-mcp-cat-filter="${category}" aria-pressed="false"[^>]*>${category}<span class="n">${count}</span>`));
    }
    // The chosen category narrows the matches further.
    const state = searching("");
    state.mcp.category = first.category;
    expect(entryIds(mcpCatalogResults(state)).filter((id) => id !== "")).toEqual(
      MCP_CATALOG.filter((entry) => entry.category === first.category).map((entry) => entry.id),
    );
    const other = MCP_CATALOG.find((entry) => entry.category !== first.category);
    if (other === undefined) return;
    state.mcp.query = other.title;
    expect(entryIds(mcpCatalogResults(state))).not.toContain(other.id);
  });

  it("says nothing matches, keeps Custom and leaves the installed servers alone", () => {
    const state = searching("zzzz-no-such-entry");
    const catalog = mcpCatalogResults(state);
    expect(catalog).toContain("data-mcp-empty");
    expect(catalog).toContain("No catalog entry matches");
    for (const entry of MCP_CATALOG) expect(catalog).not.toContain(`data-mcp-entry="${entry.id}"`);
    expect(catalog).toContain("data-mcp-entry-custom");
    expect(catalog).toContain("data-mcp-custom");
    expect(mcpView(state)).toContain("@acme/docs-mcp@1.2.3");
    expect(mcpCatalogResults(searching("zzzz-no-such-entry", "es"))).toContain("Ninguna entrada del catálogo coincide");
    expect(mcpCatalogResults(searching(""))).not.toContain("data-mcp-empty");
  });

  it("builds the box with the markup both catalogs share", () => {
    expect(searchBox("x", "L", "P", 'a"b')).toBe(
      '<div class="csearch"><label for="x">L</label><input id="x" type="search" autocomplete="off" spellcheck="false" placeholder="P" value="a&quot;b"></div>',
    );
  });
});

describe("add form", () => {
  it("warns about third-party code and requires the acknowledgement", () => {
    const state = stateWith();
    state.mcp.form = newForm();
    const html = mcpView(state);
    expect(html).toContain("Third-party code.");
    expect(html).toContain("data-mcp-ack");
    // Both ways to add a server are on offer: the remote one is no longer "not available yet".
    expect(html).toContain('value="http"> The service hosts its own MCP server at a URL');
    expect(html).not.toContain("not available yet");
    // Each field explains itself, and the transport hint says it is about the program, not the service.
    expect(html).toContain("This is about the small MCP program, not your service.");
    expect(html).toContain("such as @dokploy/mcp");
    expect(html).toContain("Leave it empty.");
    expect(html).toContain("Mark keys and passwords as Secret");
  });
  it("validates id, package, version, env names and the acknowledgement", () => {
    const form = newForm();
    expect(Object.keys(validateForm(form)).sort()).toEqual(["ack", "id", "package", "version"]);
    Object.assign(form, { id: "docs", package: "@acme/docs", version: "^1.0.0", ack: true });
    expect(validateForm(form)).toEqual({ version: "errVersion" });
    form.version = "1.0.0";
    form.env.push({ key: 9, name: "bad name", kind: "secret", value: "", existing: null, secretSet: false, action: "replace", prefix: "" });
    expect(validateForm(form)).toEqual({ "env:9": "errEnvName" });
  });
  it("builds the body with secrets as secretValue", () => {
    const form = newForm();
    Object.assign(form, { id: "docs", package: "@acme/docs", version: "1.0.0", bin: "docs", ack: true });
    form.env.push({ key: 1, name: "TOKEN", kind: "secret", value: "s3", existing: null, secretSet: false, action: "replace", prefix: "" });
    form.env.push({ key: 2, name: "MODE", kind: "value", value: "x", existing: null, secretSet: false, action: "replace", prefix: "" });
    expect(addBody(form)).toEqual({ id: "docs", transport: "stdio", package: "@acme/docs", version: "1.0.0", bin: "docs", env: { TOKEN: { secretValue: "s3" }, MODE: { value: "x" } } });
  });
  it("edit sends only what changed and never an untouched secret", () => {
    const form = editForm(SERVER);
    expect(editBody(form)).toEqual({});
    form.version = "1.2.4";
    form.ack = true;
    form.env[0]!.action = "clear";
    expect(editBody(form)).toEqual({ version: "1.2.4", env: { TOKEN: null } });
  });
  it("shows set/not set with Replace and Clear on edit, and a replace box starts empty", () => {
    const state = stateWith();
    state.mcp.form = editForm(SERVER);
    expect(mcpView(state)).toContain("data-env-replace");
    state.mcp.form.env[0]!.action = "replace";
    const html = mcpView(state);
    expect(html).toMatch(/type="password" autocomplete="new-password" value=""/);
    // What the owner typed survives a redraw; the server's value never appears.
    state.mcp.form.env[0]!.value = "typed-secret";
    expect(mcpView(state)).toMatch(/type="password" autocomplete="new-password" value="typed-secret"/);
    expect(mcpView(state)).not.toContain("s3cret-from-server");
  });
});

describe("catalog and form", () => {
  const dokploy = MCP_CATALOG.find((entry): entry is StdioCatalogEntry => entry.id === "dokploy")!;

  it("shows the catalog with no click, Dokploy and Custom included, and no header add button", () => {
    const { state } = controller(fakeApi());
    const html = mcpView(state);
    expect(html).toContain('data-mcp-entry="dokploy"');
    expect(html).toContain('data-mcp-pick="dokploy"');
    expect(html).toContain("https://github.com/Dokploy/mcp");
    expect(html).toContain("Custom (advanced)");
    expect(html).toContain("data-mcp-custom");
    expect(html).not.toContain("data-mcp-add");
    expect(html).not.toContain("Add MCP server");
    expect(html).not.toContain("data-mcp-cancel");
    // Installed comes first, then the catalog.
    expect(html.indexOf("Installed")).toBeLessThan(html.indexOf('data-mcp-entry="dokploy"'));
  });
  it("Custom opens the custom form and hides the catalog; cancelling brings it back", () => {
    const { ctl, state } = controller(fakeApi());
    ctl.openCustom();
    expect(state.mcp.form?.catalog).toBeNull();
    const html = mcpView(state);
    expect(html).toContain('data-mcp-f="package"');
    expect(html).not.toContain("data-mcp-entry=");
    expect(html).not.toContain("data-mcp-custom");
    ctl.closeForm();
    expect(mcpView(state)).toContain('data-mcp-entry="dokploy"');
  });
  it("picking an entry hides the catalog while its form is open", () => {
    const { ctl, state } = controller(fakeApi());
    ctl.openCatalog("dokploy");
    const html = mcpView(state);
    expect(html).toContain('data-mcp-catalog="dokploy"');
    expect(html).not.toContain("data-mcp-pick=");
    expect(html).toContain("data-mcp-cancel");
  });
  it("the catalog reads in Spanish too", () => {
    const html = mcpView(stateWith(LIST, "es"));
    expect(html).toContain("Instalados");
    expect(html).toContain("Gestiona desde tu IA");
    expect(html).toContain("Personalizado (avanzado)");
  });
  it("marks an installed entry Added, without its pick button, by package or url and not by id", () => {
    const github = MCP_CATALOG.find((entry) => entry.id === "github")!;
    if (github.transport !== "http") throw new Error("github is a remote entry");
    const state = stateWith({
      ...LIST,
      servers: [
        { ...SERVER, id: "my-deploys", package: "@dokploy/mcp", version: "0.1.0" },
        { ...SERVER, id: "gh-renamed", transport: "http", url: github.url },
      ],
      invalid: [],
    });
    const html = mcpView(state);
    expect(html).toContain('data-mcp-added="dokploy"');
    expect(html).toContain('data-mcp-added="github"');
    expect(html).toContain("Added");
    // Still pickable: a second instance (another host, another key) needs no integrity pin of its own.
    expect(html).toContain('data-mcp-pick="dokploy"');
    expect(html).toContain('data-mcp-pick="github"');
    // The source link stays.
    expect(html).toContain("https://github.com/Dokploy/mcp");
    expect(html).toContain("data-mcp-custom");
    expect(mcpView(stateWith({ ...LIST, servers: [SERVER], invalid: [] }))).not.toContain('data-mcp-added="dokploy"');
  });
  it("does not say there are no servers when unreadable entries are listed", () => {
    const t = stringsFor(emptyState("en")).mcp;
    expect(mcpView(stateWith({ ...LIST, servers: [], invalid: [] }))).toContain(t.empty);
    expect(mcpView(stateWith({ ...LIST, servers: [], invalid: [{ id: "broken", reason: "bad version" }] }))).not.toContain(t.empty);
  });
  it("catalogInstalled ignores the version and the id, and tells the transports apart", () => {
    const github = MCP_CATALOG.find((entry) => entry.id === "github")!;
    if (github.transport !== "http") throw new Error("github is a remote entry");
    expect(catalogInstalled(dokploy, [{ ...SERVER, id: "x", package: "@dokploy/mcp", version: "9.9.9" }])).toBe(true);
    expect(catalogInstalled(dokploy, [{ ...SERVER, package: "@dokploy/other" }])).toBe(false);
    expect(catalogInstalled(dokploy, [{ id: "r", enabled: true, transport: "http", tools: {}, url: github.url }])).toBe(false);
    expect(catalogInstalled(github, [{ ...SERVER, transport: "http", url: `${github.url}x` }])).toBe(false);
    expect(catalogInstalled(github, [])).toBe(false);
    // The same endpoint written differently still counts.
    const http = (url: string) => [{ ...SERVER, transport: "http" as const, url }];
    expect(catalogInstalled(github, http("https://API.githubcopilot.com:443/mcp"))).toBe(true);
    expect(catalogInstalled(github, http("not a url"))).toBe(false);
  });
  it("choosing an entry opens the short form: name prefilled, defaults filled, key hidden", () => {
    const { ctl, state } = controller(fakeApi());
    ctl.openCatalog("dokploy");
    const html = mcpView(state);
    expect(html).toContain('data-mcp-catalog="dokploy"');
    expect(html).toContain('id="mcp-f-id" data-mcp-f="id" value="dokploy"');
    expect(html).toMatch(/data-mcp-cat="DOKPLOY_URL" type="text"/);
    expect(html).toMatch(/data-mcp-cat="DOKPLOY_API_KEY" type="password" autocomplete="new-password"/);
    // The tool set is a dropdown, never free text: an unknown value would silently mean all 604 tools.
    expect(html).toMatch(/<select id="mcp-cat-DOKPLOY_TOOL_PRESET" data-mcp-cat="DOKPLOY_TOOL_PRESET"/);
    expect(html).toContain('<option value="deploy" selected>Deploying apps (recommended)');
    expect(html).toContain('<option value="all">Everything: all 604 tools');
    expect(html).not.toMatch(/<input[^>]*data-mcp-cat="DOKPLOY_TOOL_PRESET"/);
    expect(html).toContain('placeholder="https://dokploy.example.com"');
    expect(html).toContain("Your Dokploy URL");
    expect(html).toContain("Stored encrypted; never shown again.");
    expect(html).toContain("data-mcp-ack");
    // Labels are tied to their inputs, and the package, version and integrity are not asked for.
    expect(html).toContain('for="mcp-cat-DOKPLOY_URL"');
    expect(html).not.toContain('data-mcp-f="package"');
    expect(html).not.toContain('data-mcp-f="version"');
  });
  it("flags missing required fields and the acknowledgement, accessibly", async () => {
    const add = vi.fn();
    const { ctl, state } = controller(fakeApi({ add }));
    ctl.openCatalog("dokploy");
    await ctl.submitForm();
    expect(add).not.toHaveBeenCalled();
    expect(state.mcp.form?.errors).toEqual({ "cat:DOKPLOY_URL": "errRequired", "cat:DOKPLOY_API_KEY": "errRequired", ack: "errAck" });
    const html = mcpView(state);
    expect(html).toContain('aria-invalid="true" aria-describedby="mcp-hint-DOKPLOY_URL mcp-err-cat:DOKPLOY_URL"');
    expect(html).toContain('id="mcp-err-cat:DOKPLOY_API_KEY"');
    expect(html).toContain('id="mcp-err-ack"');
    // The name uses the same rule as the custom form; an optional field may be empty.
    const form = catalogForm(dokploy);
    Object.assign(form, { id: "Bad Name", ack: true, values: { DOKPLOY_URL: "https://d.example", DOKPLOY_API_KEY: "k", DOKPLOY_TOOL_PRESET: "" } });
    expect(validateForm(form)).toEqual({ id: "errId" });
  });
  it("builds the normal add body with the entry's pin and the typed env", () => {
    const form = catalogForm(dokploy);
    Object.assign(form, { ack: true, values: { DOKPLOY_URL: " https://d.example ", DOKPLOY_API_KEY: "key-1", DOKPLOY_TOOL_PRESET: "" } });
    expect(addBody(form)).toEqual({
      id: "dokploy",
      transport: "stdio",
      package: "@dokploy/mcp",
      version: "0.30.7",
      integrity: dokploy.integrity,
      // The empty optional field is omitted; the key is a secret.
      env: { DOKPLOY_URL: { value: "https://d.example" }, DOKPLOY_API_KEY: { secretValue: "key-1" } },
    });
    expect(catalogBody(form, dokploy)).toEqual(addBody(form));
    form.values["DOKPLOY_TOOL_PRESET"] = "deploy";
    expect((addBody(form)["env"] as Record<string, unknown>)["DOKPLOY_TOOL_PRESET"]).toEqual({ value: "deploy" });
  });
  it("sends a catalog entry's bin, and leaves it out for an entry without one", () => {
    const form = catalogForm(dokploy);
    expect(catalogBody(form, dokploy)).not.toHaveProperty("bin");
    const several = { ...dokploy, bin: "tool-dns" };
    expect(catalogBody(form, several)).toMatchObject({ package: "@dokploy/mcp", bin: "tool-dns" });
  });
  it("saving posts that body through the existing add call and closes the form", async () => {
    const add = vi.fn().mockResolvedValue({ ok: true, value: { server: { ...SERVER, id: "dokploy" } } });
    const { ctl, state } = controller(fakeApi({ add }));
    ctl.openCatalog("dokploy");
    ctl.syncForm({ package: "", version: "", bin: "", ack: true, values: { DOKPLOY_URL: "https://d.example", DOKPLOY_API_KEY: "k" }, rows: [] });
    await ctl.submitForm();
    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({ id: "dokploy", package: "@dokploy/mcp", version: "0.30.7", integrity: dokploy.integrity }),
      null,
    );
    expect(state.mcp.form).toBeNull();
    expect(state.mcp.list?.servers.some((server) => server.id === "dokploy")).toBe(true);
  });
  it("shows no pin prompt once the test observes the pinned integrity", () => {
    const state = stateWith();
    const outcome = { ...DONE, integrity: { pinned: dokploy.integrity, observed: dokploy.integrity } };
    state.mcp.tests["docs"] = { phase: "done", runId: "r", outcome, pinning: false };
    const html = mcpView(state);
    expect(html).not.toContain("Pin this integrity");
    expect(html).not.toContain("data-pin=");
  });
  it("shows the Node notice after a test only when the package declared another Node", () => {
    const state = stateWith();
    state.mcp.tests["docs"] = { phase: "done", runId: "r", outcome: { ...DONE, nodeMismatch: { required: ">=24", running: "22.22.1" } }, pinning: false };
    expect(mcpView(state)).toContain("declares Node &gt;=24, and Pontix runs Node 22.22.1");
    state.mcp.tests["docs"] = { phase: "done", runId: "r", outcome: DONE, pinning: false };
    expect(mcpView(state)).not.toContain("declares Node");
  });
  it("GitHub: the card shows the address, the form asks only for the token and uses the data acknowledgement", () => {
    const { ctl, state } = controller(fakeApi());
    const catalog = mcpView(state);
    expect(catalog).toContain('data-mcp-entry="github"');
    expect(catalog).toContain("api.githubcopilot.com/mcp/");
    expect(catalog).toContain("https://github.com/github/github-mcp-server");
    ctl.openCatalog("github");
    const html = mcpView(state);
    expect(html).toContain('data-mcp-catalog="github"');
    expect(html).toMatch(/data-mcp-cat="Authorization" type="password" autocomplete="new-password"/);
    expect(html).not.toContain('data-mcp-cat="X-MCP-Toolsets"');
    expect(html).toContain("Personal access token");
    expect(html).toContain("data-mcp-ack");
    expect(html).toContain(stringsFor(state).mcp.remoteWarnTitle);
    expect(html).not.toContain(stringsFor(state).mcp.codeWarnTitle);
  });
  it("GitHub: a missing token and the acknowledgement are flagged", async () => {
    const add = vi.fn();
    const { ctl, state } = controller(fakeApi({ add }));
    ctl.openCatalog("github");
    await ctl.submitForm();
    expect(add).not.toHaveBeenCalled();
    expect(state.mcp.form?.errors).toEqual({ "cat:Authorization": "errRequired", ack: "errAckRemote" });
  });
  it("GitHub: builds the remote body with the Bearer-prefixed secret and the fixed toolsets", () => {
    const github = MCP_CATALOG.find((entry) => entry.id === "github")!;
    const form = catalogForm(github);
    Object.assign(form, { ack: true, values: { Authorization: " ghp_abc " } });
    expect(validateForm(form)).toEqual({});
    expect(addBody(form)).toEqual({
      id: "github",
      transport: "http",
      url: "https://api.githubcopilot.com/mcp/",
      headers: {
        Authorization: { secretValue: "ghp_abc", prefix: "Bearer " },
        "X-MCP-Toolsets": { value: "repos,issues,pull_requests,users" },
      },
    });
    expect(catalogBody(form, github)).toEqual(addBody(form));
  });
  it("GitHub: drops a pasted Bearer prefix so the token is not sent as `Bearer Bearer …`", () => {
    const github = MCP_CATALOG.find((entry) => entry.id === "github")!;
    for (const pasted of ["Bearer ghp_abc", "bearer  ghp_abc", " BEARER ghp_abc "]) {
      const form = catalogForm(github);
      Object.assign(form, { ack: true, values: { Authorization: pasted } });
      expect(catalogBody(form, github)["headers"]).toMatchObject({ Authorization: { secretValue: "ghp_abc", prefix: "Bearer " } });
    }
    // A token that merely starts with the letters of the prefix is kept whole.
    const form = catalogForm(github);
    Object.assign(form, { ack: true, values: { Authorization: "Bearerless_token" } });
    expect(catalogBody(form, github)["headers"]).toMatchObject({ Authorization: { secretValue: "Bearerless_token" } });
  });
  it("escapes a hostile typed value and has every catalog string", () => {
    const state = stateWith();
    state.mcp.form = catalogForm(dokploy);
    state.mcp.form.values["DOKPLOY_URL"] = '"><script>alert(1)</script>';
    const html = mcpView(state);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

function fakeApi(over: Partial<McpApi> = {}): McpApi {
  const no = (): Promise<McpResult<never>> => Promise.resolve({ ok: false, status: 500, error: "x", message: "" });
  return { list: no, add: no, edit: no, remove: no, enable: no, startTest: no, testResult: no, saveTools: no, ...over } as McpApi;
}

function controller(api: McpApi, state = stateWith()) {
  const toast = vi.fn();
  const ctl = createMcpController({ state, api, t: () => stringsFor(state), toast, redraw: () => undefined, sleep: () => Promise.resolve(), pollMs: 0 });
  return { ctl, state, toast };
}

const DONE = { ok: true as const, server: { name: "Docs", version: "1.2.3" }, integrity: { pinned: null, observed: "sha512-abc" }, toolCount: 2, tools: TOOLS };

describe("catalog category", () => {
  it("keeps the chosen chip in the state and redraws", () => {
    const state = stateWith();
    const redraw = vi.fn();
    const ctl = createMcpController({ state, api: fakeApi(), t: () => stringsFor(state), toast: vi.fn(), redraw, sleep: () => Promise.resolve(), pollMs: 0 });

    ctl.setCategory("developer");
    expect(state.mcp.category).toBe("developer");
    ctl.setCategory(null);
    expect(state.mcp.category).toBeNull();
    expect(redraw).toHaveBeenCalledTimes(2);
  });
});

describe("test polling and tool picker", () => {
  it("polls until done and builds the picker with the default selection", async () => {
    const answers = [{ state: "running", runId: "r" }, { state: "running", runId: "r" }, { state: "done", runId: "r", ...DONE }];
    const api = fakeApi({
      startTest: () => Promise.resolve({ ok: true, value: { runId: "r", state: "running" } }),
      testResult: () => Promise.resolve({ ok: true, value: answers.shift() as never }),
    });
    const { ctl, state } = controller(api);
    await ctl.startTest("docs");
    expect(state.mcp.tests["docs"]?.phase).toBe("done");
    const picker = state.mcp.pickers["docs"]!;
    expect(picker.selected).toEqual({ read_a: true, write_b: false });
    const html = mcpView(state);
    expect(html).toContain("Pin this integrity");
    expect(html).toContain("read-only");
    expect(html).toContain("writes");
  });
  it("can stop waiting", async () => {
    let release: () => void = () => undefined;
    const api = fakeApi({
      startTest: () => Promise.resolve({ ok: true, value: { runId: "r", state: "running" } }),
      testResult: () => new Promise((resolve) => { release = () => resolve({ ok: true, value: { state: "running", runId: "r" } }); }),
    });
    const { ctl, state } = controller(api);
    const running = ctl.startTest("docs");
    await Promise.resolve();
    await Promise.resolve();
    ctl.stopWaiting("docs");
    release();
    await running;
    expect(state.mcp.tests["docs"]?.phase).toBe("stopped");
  });
  it("renders a hostile description as inert text", async () => {
    const { state } = controller(fakeApi());
    state.mcp.tests["docs"] = { phase: "done", runId: "r", outcome: DONE, pinning: false };
    state.mcp.pickers["docs"] = newPicker(TOOLS);
    const html = mcpView(state);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
    state.mcp.dialog = { kind: "consent", id: "docs", tool: "write_b" };
    const dialog = mcpDialogMarkup(state);
    expect(dialog).not.toContain("<script>");
    expect(dialog).not.toContain("<img");
    expect(dialog).toContain("write_b");
  });
  it("a write row opens the confirm dialog, and confirming sends consent with the fingerprint", async () => {
    const saveTools = vi.fn().mockResolvedValue({ ok: true, value: { server: SERVER } });
    const { ctl, state } = controller(fakeApi({ saveTools }));
    state.mcp.pickers["docs"] = newPicker(TOOLS);
    ctl.toggleTool("docs", "write_b", true);
    expect(state.mcp.dialog).toEqual({ kind: "consent", id: "docs", tool: "write_b" });
    expect(state.mcp.pickers["docs"]!.selected["write_b"]).toBe(false);
    await ctl.confirmDialog();
    await ctl.saveTools("docs");
    expect(saveTools).toHaveBeenCalledWith(
      "docs",
      { tools: { write_b: true }, consent: { write_b: { fingerprint: "fp-write_b", annotations: { readOnlyHint: false } } } },
      null,
    );
  });
  it("cancelling the dialog leaves the write tool off", () => {
    const { ctl, state } = controller(fakeApi());
    state.mcp.pickers["docs"] = newPicker(TOOLS);
    ctl.toggleTool("docs", "write_b", true);
    ctl.closeDialog();
    expect(state.mcp.pickers["docs"]!.selected["write_b"]).toBe(false);
  });
  it("asks to re-test on stale_fingerprint", async () => {
    const saveTools = vi.fn().mockResolvedValue({ ok: false, status: 409, error: "stale_fingerprint", message: "" });
    const { ctl, state } = controller(fakeApi({ saveTools }));
    state.mcp.pickers["docs"] = newPicker(TOOLS);
    ctl.toggleTool("docs", "write_b", true);
    await ctl.confirmDialog();
    await ctl.saveTools("docs");
    expect(state.mcp.pickers["docs"]!.failure?.kind).toBe("retest");
  });
  it("pins the observed integrity explicitly", async () => {
    const edit = vi.fn().mockResolvedValue({ ok: true, value: { server: SERVER } });
    const { ctl, state } = controller(fakeApi({ edit }));
    state.mcp.tests["docs"] = { phase: "done", runId: "r", outcome: DONE, pinning: false };
    await ctl.pin("docs");
    expect(edit).toHaveBeenCalledWith("docs", { integrity: "sha512-abc" }, null);
  });
  it("filters by search and read-only", () => {
    const state = stateWith();
    state.mcp.tests["docs"] = { phase: "done", runId: "r", outcome: DONE, pinning: false };
    const picker = newPicker(TOOLS);
    state.mcp.pickers["docs"] = picker;
    picker.readOnlyOnly = true;
    const html = mcpView(state);
    expect(html).toContain('data-tool-row="read_a"');
    expect(html).not.toContain('data-tool-row="write_b"');
  });
});

describe("grouped tool picker", () => {
  const GROUPED = [
    tool({ name: "server-one", enabled: true, description: "Get status" }),
    tool({ name: "application-one", enabled: true, title: "Application One", description: "GET /application.one" }),
    tool({ name: "application-delete", access: "writes", destructive: true, enabled: true, consented: true, description: "Removes it.\nDELETE /application.delete" }),
    tool({ name: "application-list" }),
    tool({ name: "ping" }),
    tool({ name: "Zed-x", title: "Something else" }),
  ];
  function open(picker = newPicker(GROUPED)) {
    const { ctl, state } = controller(fakeApi());
    state.mcp.tests["docs"] = { phase: "done", runId: "r", outcome: DONE, pinning: false };
    state.mcp.pickers["docs"] = picker;
    return { ctl, state, picker };
  }

  it("groups by prefix, alphabetically, with Other last and tools in order", () => {
    const groups = toolGroups(GROUPED);
    expect(groups.map((g) => g.key)).toEqual(["application", "server", "Zed", ""]);
    expect(groups[0]!.tools.map((t) => t.name)).toEqual(["application-one", "application-delete", "application-list"]);
    expect(groups[3]!.tools.map((t) => t.name)).toEqual(["ping"]);
  });

  it("shows N of M on per group and the summary numbers", () => {
    const picker = newPicker(GROUPED);
    expect(groupCount(picker, toolGroups(GROUPED)[0]!)).toEqual({ on: 2, total: 3 });
    expect(pickerSummary(picker)).toEqual({ on: 3, total: 6, writes: 1 });
    const { state } = open(picker);
    const html = mcpView(state);
    expect(html).toContain("2 of 3 on");
    expect(html).toContain("3 of 6 tools on, 1 of them write");
    expect(html).toContain(">Other<");
    const es = stateWith(LIST, "es");
    es.mcp.tests["docs"] = { phase: "done", runId: "r", outcome: DONE, pinning: false };
    es.mcp.pickers["docs"] = newPicker(GROUPED);
    expect(mcpView(es)).toContain("3 de 6 herramientas activas, 1 de ellas escriben");
  });

  it("renders groups closed by default, each with its own two buttons outside the summary", () => {
    const html = mcpView(open().state);
    expect(html).toMatch(/<details class="tgroup" data-group="application">/);
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(html).toContain('data-group-on="application"');
    expect(html).toContain('aria-label="Turn off all the tools in application"');
    for (const summary of html.match(/<summary>.*?<\/summary>/g) ?? []) expect(summary).not.toContain("<button");
  });

  it("group read-only on never turns on a write tool; all off clears the group", () => {
    const { ctl, picker } = open(newPicker(GROUPED.map((t) => ({ ...t, enabled: false }))));
    ctl.groupReadOnlyOn("docs", "application");
    expect(picker.selected["application-one"]).toBe(true);
    expect(picker.selected["application-list"]).toBe(true);
    expect(picker.selected["application-delete"]).toBe(false);
    expect(picker.selected["server-one"]).toBe(false);
    expect(picker.consents["application-delete"]).toBeUndefined();
    ctl.groupAllOff("docs", "application");
    expect(["application-one", "application-delete", "application-list"].map((n) => picker.selected[n])).toEqual([false, false, false]);
  });

  it("search hides empty groups and opens the ones that match", () => {
    const { state, picker } = open();
    picker.query = "list";
    const html = mcpView(state);
    expect(html).toMatch(/<details class="tgroup" data-group="application" open>/);
    expect(html).not.toContain('data-group="server"');
    expect(html).toContain('data-tool-row="application-list"');
    expect(html).not.toContain('data-tool-row="application-one"');
    picker.readOnlyOnly = true;
    picker.query = "delete";
    expect(mcpView(state)).toContain("No tools match.");
  });

  it("a compact row hides a redundant title and the HTTP line, keeps useful text", () => {
    const html = mcpView(open().state);
    expect(html).not.toContain("Application One");
    expect(html).not.toContain("GET /application.one");
    expect(html).not.toContain("DELETE /application.delete");
    expect(html).toContain("Removes it.");
    expect(html).toContain("Something else");
    // Prose that starts with an HTTP verb is not an HTTP call.
    expect(html).toContain("Get status");
  });

  it("ignores group actions while a save is in flight, and disables their buttons", () => {
    const { ctl, state, picker } = open(newPicker(GROUPED.map((t) => ({ ...t, enabled: false }))));
    picker.saving = true;
    ctl.groupReadOnlyOn("docs", "application");
    expect(picker.selected["application-one"]).toBe(false);
    picker.selected["application-one"] = true;
    ctl.groupAllOff("docs", "application");
    expect(picker.selected["application-one"]).toBe(true);
    expect(mcpView(state)).toMatch(/data-group-on="application" disabled/);
  });

  it("keeps a group open across a redraw, but does not record the opening forced by a search", () => {
    const { ctl, state, picker } = open();
    ctl.setGroupOpen("docs", "server", true);
    ctl.toggleTool("docs", "server-one", false);
    expect(mcpView(state)).toMatch(/data-group="server" open>/);
    picker.query = "list";
    ctl.setGroupOpen("docs", "application", true);
    picker.query = "";
    expect(mcpView(state)).not.toMatch(/data-group="application" open>/);
    ctl.setGroupOpen("docs", "server", false);
    expect(mcpView(state)).not.toMatch(/data-group="server" open>/);
  });
});

describe("add flow", () => {
  it("refuses to send an invalid form and shows the error inline", async () => {
    const add = vi.fn();
    const { ctl, state } = controller(fakeApi({ add }));
    ctl.openCustom();
    await ctl.submitForm();
    expect(add).not.toHaveBeenCalled();
    expect(mcpView(state)).toContain('role="alert"');
  });
  it("shows the API's refusal in the form", async () => {
    const add = vi.fn().mockResolvedValue({ ok: false, status: 409, error: "id_taken_by_connector", message: "" });
    const { ctl, state } = controller(fakeApi({ add }));
    ctl.openCustom();
    Object.assign(state.mcp.form!, { id: "docs", package: "@a/b", version: "1.0.0", ack: true });
    await ctl.submitForm();
    expect(mcpView(state)).toContain("belongs to a connector");
  });
});

describe("a typed secret in a new row", () => {
  it("survives a redraw", () => {
    const state = stateWith();
    state.mcp.form = newForm();
    state.mcp.form.env.push({ key: 1, name: "TOKEN", kind: "secret", value: "typed", existing: null, secretSet: false, action: "replace", prefix: "" });
    expect(mcpView(state)).toMatch(/type="password" autocomplete="new-password" value="typed"/);
  });
});

describe("a form closed while saving", () => {
  it("still updates the list and drops the old test, without reopening the form", async () => {
    let finish: (value: McpResult<{ server: McpServerView }>) => void = () => undefined;
    const edit = vi.fn(() => new Promise<McpResult<{ server: McpServerView }>>((resolve) => { finish = resolve; }));
    const redraw = vi.fn();
    const state = stateWith();
    const ctl = createMcpController({ state, api: fakeApi({ edit }), t: () => stringsFor(state), toast: vi.fn(), redraw });
    ctl.openEdit("docs");
    state.mcp.form!.version = "1.2.4";
    state.mcp.form!.ack = true;
    state.mcp.tests["docs"] = { phase: "done", runId: "r", outcome: DONE, pinning: false };
    state.mcp.pickers["docs"] = newPicker(TOOLS);
    const saving = ctl.submitForm();
    ctl.closeForm();
    redraw.mockClear();
    finish({ ok: true, value: { server: { ...SERVER, version: "1.2.4" } } });
    await saving;
    expect(state.mcp.form).toBeNull();
    expect(state.mcp.list?.servers.find((s) => s.id === "docs")?.version).toBe("1.2.4");
    expect(state.mcp.tests["docs"]).toBeUndefined();
    expect(state.mcp.pickers["docs"]).toBeUndefined();
    expect(redraw).toHaveBeenCalled();
  });
});

// -- Remote (HTTP) servers -----------------------------------------------------------

const REMOTE: McpServerView = {
  id: "gh",
  enabled: true,
  transport: "http",
  tools: {},
  url: "https://mcp.example.com/mcp",
  headers: { Authorization: { kind: "secret", set: true, prefix: "Bearer " }, "X-Org": { kind: "value", value: "acme" } },
  status: { state: "ready", tools: [], toolCount: 2, needsConsent: [] },
};

function remoteForm() {
  const form = newForm();
  form.transport = "http";
  return form;
}

function headerRow(form: ReturnType<typeof newForm>, over: Partial<ReturnType<typeof newRow>>) {
  const row = { ...newRow(form), ...over };
  form.headers.push(row);
  return row;
}

describe("remote server: address rules", () => {
  it("accepts https and http to this machine only", () => {
    for (const ok of ["https://mcp.example.com/mcp", "http://localhost:7800/mcp", "http://127.0.0.1/mcp", "http://127.5.5.5:1/x", "http://[::1]:9/mcp"]) {
      expect(urlProblem(ok), ok).toBeUndefined();
    }
    expect(urlProblem("http://mcp.example.com/mcp")).toBe("errUrlScheme");
    expect(urlProblem("ftp://mcp.example.com")).toBe("errUrlScheme");
    expect(urlProblem("not a url")).toBe("errUrl");
    expect(urlProblem("")).toBe("errUrl");
  });
  it("refuses a query, a fragment (even an empty one) and a sign-in in the address", () => {
    expect(urlProblem("https://mcp.example.com/mcp?token=x")).toBe("errUrlQuery");
    expect(urlProblem("https://mcp.example.com/mcp?")).toBe("errUrlQuery");
    expect(urlProblem("https://mcp.example.com/mcp#frag")).toBe("errUrlQuery");
    expect(urlProblem("https://me:pw@mcp.example.com/mcp")).toBe("errUrlSecret");
    expect(urlProblem("https://me@mcp.example.com/mcp")).toBe("errUrlSecret");
  });
});

describe("remote server: the add form", () => {
  it("shows the address and headers, no package fields, and enables the remote radio", () => {
    const state = stateWith();
    state.mcp.form = remoteForm();
    const html = mcpView(state);
    expect(html).toContain('data-mcp-f="url"');
    expect(html).toContain("data-env-add");
    expect(html).toContain("Add header");
    expect(html).not.toContain('data-mcp-f="package"');
    expect(html).toMatch(/value="http" checked>/);
    expect(html).not.toMatch(/data-mcp-transport="http"[^>]*disabled/);
  });
  it("words the acknowledgement about data, not code, and keeps the package wording for a package", () => {
    const state = stateWith();
    state.mcp.form = remoteForm();
    const remote = mcpView(state);
    expect(remote).toContain("Your data goes to this service.");
    expect(remote).toContain("sends your AI&#39;s tool calls, with their arguments");
    expect(remote).toContain("No code from the service runs on this machine");
    expect(remote).toContain("I understand, and I trust this service");
    expect(remote).not.toContain("Third-party code.");
    expect(remote).not.toContain("I trust this package");
    state.mcp.form = newForm();
    const local = mcpView(state);
    expect(local).toContain("Third-party code.");
    expect(local).toContain("I understand, and I trust this package");
    expect(local).not.toContain("Your data goes to this service.");
  });
  it("words it in Spanish with tú", () => {
    const state = stateWith(LIST, "es");
    state.mcp.form = remoteForm();
    const html = mcpView(state);
    expect(html).toContain("Tus datos van a este servicio.");
    expect(html).toContain("Lo entiendo y confío en este servicio");
    expect(html).not.toMatch(/\busted\b/i);
  });
  it("does not ask for the npm acknowledgement for a remote server", () => {
    const form = remoteForm();
    expect(runsNewCode(form)).toBe(false);
    Object.assign(form, { id: "gh", url: "https://mcp.example.com/mcp" });
    expect(validateForm(form)).toEqual({ ack: "errAckRemote" });
    form.ack = true;
    expect(validateForm(form)).toEqual({});
    // Not a package server's fields: nothing about a package is checked.
    expect(validateForm(form)).not.toHaveProperty("package");
  });
  it("checks the id and the address before sending", () => {
    const form = remoteForm();
    form.ack = true;
    expect(validateForm(form)).toEqual({ id: "errId", url: "errUrl" });
    Object.assign(form, { id: "gh", url: "http://mcp.example.com/mcp" });
    expect(validateForm(form)).toEqual({ url: "errUrlScheme" });
  });
  it("refuses a header name that is not a name, one Pontix sets itself (any case), and a repeat (any case)", () => {
    const form = remoteForm();
    Object.assign(form, { id: "gh", url: "https://mcp.example.com/mcp", ack: true });
    const bad = headerRow(form, { name: "Bad Name" });
    const reserved = headerRow(form, { name: "Content-Type" });
    const reservedLower = headerRow(form, { name: "mcp-session-id" });
    const first = headerRow(form, { name: "X-Org" });
    const again = headerRow(form, { name: "x-org" });
    expect(validateForm(form)).toEqual({
      [`env:${bad.key}`]: "errHeaderName",
      [`env:${reserved.key}`]: "errHeaderReserved",
      [`env:${reservedLower.key}`]: "errHeaderReserved",
      [`env:${again.key}`]: "errHeaderDuplicate",
    });
    expect(first.key).not.toBe(again.key);
  });
  it("refuses every reserved header the server refuses", () => {
    for (const name of ["Host", "Content-Length", "Content-Type", "Accept", "Connection", "Transfer-Encoding", "Mcp-Session-Id", "Mcp-Protocol-Version", "Last-Event-Id"]) {
      const form = remoteForm();
      Object.assign(form, { id: "gh", url: "https://mcp.example.com/mcp", ack: true });
      const row = headerRow(form, { name });
      expect(validateForm(form), name).toEqual({ [`env:${row.key}`]: "errHeaderReserved" });
    }
  });
  it("lets a hyphenated header be a secret, and refuses two that would be stored under one name", () => {
    const form = remoteForm();
    Object.assign(form, { id: "gh", url: "https://mcp.example.com/mcp", ack: true });
    headerRow(form, { name: "X-Api-Key", kind: "secret", value: "k" });
    expect(validateForm(form)).toEqual({});
    const clash = headerRow(form, { name: "X_Api_Key", kind: "secret", value: "j" });
    expect(validateForm(form)).toEqual({ [`env:${clash.key}`]: "errHeaderSecretShared" });
    // As a plain value nothing is stored, so the two names do not clash.
    clash.kind = "value";
    expect(validateForm(form)).toEqual({});
  });
  it("refuses a secret header whose name still does not fit the store, and an empty secret", () => {
    const form = remoteForm();
    Object.assign(form, { id: "gh", url: "https://mcp.example.com/mcp", ack: true });
    const dotted = headerRow(form, { name: "X.Key", kind: "secret", value: "k" });
    const empty = headerRow(form, { name: "Authorization", kind: "secret", value: "" });
    expect(validateForm(form)).toEqual({ [`env:${dotted.key}`]: "errHeaderSecretName", [`env:${empty.key}`]: "errEnvSecret" });
    // A plain value may have a name the store could not hold.
    dotted.kind = "value";
    expect(validateForm(form)).toEqual({ [`env:${empty.key}`]: "errEnvSecret" });
  });
  it("builds the add body with secrets as secretValue, the prefix only on a secret, and blank rows left out", () => {
    const form = remoteForm();
    Object.assign(form, { id: " gh ", url: " https://mcp.example.com/mcp ", ack: true });
    headerRow(form, { name: "Authorization", kind: "secret", value: "tok", prefix: "Bearer " });
    headerRow(form, { name: "X-Api-Key", kind: "secret", value: "k2" });
    headerRow(form, { name: "X-Org", kind: "value", value: "acme", prefix: "ignored " });
    headerRow(form, { name: "  ", kind: "value", value: "" });
    expect(addBody(form)).toEqual({
      id: "gh",
      transport: "http",
      url: "https://mcp.example.com/mcp",
      headers: { Authorization: { secretValue: "tok", prefix: "Bearer " }, "X-Api-Key": { secretValue: "k2" }, "X-Org": { value: "acme" } },
    });
  });
  it("sends no headers key when there are none", () => {
    const form = remoteForm();
    Object.assign(form, { id: "gh", url: "https://mcp.example.com/mcp" });
    expect(addBody(form)).toEqual({ id: "gh", transport: "http", url: "https://mcp.example.com/mcp" });
  });
  it("switches between the two kinds of server without losing what was typed, and asks again to acknowledge", () => {
    const { ctl, state } = controller(fakeApi());
    ctl.openCustom();
    Object.assign(state.mcp.form!, { package: "@a/b", ack: true });
    ctl.setTransport("http");
    expect(state.mcp.form).toMatchObject({ transport: "http", package: "@a/b", ack: false });
    ctl.addRow();
    expect(state.mcp.form!.headers).toHaveLength(1);
    expect(state.mcp.form!.env).toHaveLength(0);
    ctl.setTransport("stdio");
    ctl.addRow();
    expect(state.mcp.form!.env).toHaveLength(1);
    ctl.removeNewRow(state.mcp.form!.headers[0]!.key);
    expect(state.mcp.form!.headers).toHaveLength(0);
  });
  it("shows a secret header's prefix box only for a secret, with Bearer on offer, and keeps what was typed", () => {
    const state = stateWith();
    state.mcp.form = remoteForm();
    const row = headerRow(state.mcp.form, { name: "Authorization", kind: "value" });
    expect(mcpView(state)).not.toContain("data-env-prefix");
    row.kind = "secret";
    row.prefix = "Bearer ";
    const html = mcpView(state);
    expect(html).toContain(`data-env-prefix="${row.key}"`);
    expect(html).toContain('value="Bearer "');
    expect(html).toContain('<option value="Bearer ">');
  });
  it("saves through the API with the built body, and shows a refusal translated", async () => {
    const add = vi.fn().mockResolvedValue({ ok: true, value: { server: REMOTE } });
    const { ctl, state } = controller(fakeApi({ add }));
    ctl.openCustom();
    ctl.setTransport("http");
    Object.assign(state.mcp.form!, { id: "gh", url: "https://mcp.example.com/mcp", ack: true });
    await ctl.submitForm();
    expect(add).toHaveBeenCalledWith({ id: "gh", transport: "http", url: "https://mcp.example.com/mcp" }, null);
    expect(state.mcp.list?.servers.some((server) => server.id === "gh")).toBe(true);
  });
});

describe("remote server: edit", () => {
  it("lists the headers as set / value, with the saved prefix, and never a value", () => {
    const state = stateWith({ ...LIST, servers: [REMOTE] });
    state.mcp.form = editForm(REMOTE);
    const html = mcpView(state);
    expect(html).toContain('value="https://mcp.example.com/mcp"');
    expect(html).toContain(">set<");
    expect(html).toContain("prefix: Bearer ");
    expect(html).toContain('value="acme"');
    expect(html).not.toMatch(/type="password"[^>]*value="[^"]+"/);
    // The kind of server is fixed.
    expect(html).toMatch(/data-mcp-transport="http" value="http" checked disabled/);
    // Nothing to acknowledge while the address stays.
    expect(html).not.toContain("data-mcp-ack");
  });
  it("sends nothing when nothing changed, and does not send an untouched secret", () => {
    const form = editForm(REMOTE);
    expect(editBody(form)).toEqual({});
    expect(validateForm(form)).toEqual({});
  });
  it("sends a new address, a replaced secret with its prefix, an added header, a changed value and null for a removed one", () => {
    const form = editForm(REMOTE);
    form.url = "https://mcp2.example.com/mcp";
    const auth = form.headers.find((row) => row.name === "Authorization")!;
    auth.action = "replace";
    auth.value = "new-token";
    const org = form.headers.find((row) => row.name === "X-Org")!;
    org.action = "clear";
    headerRow(form, { name: "X-Team", kind: "value", value: "core" });
    expect(editBody(form)).toEqual({
      url: "https://mcp2.example.com/mcp",
      headers: { Authorization: { secretValue: "new-token", prefix: "Bearer " }, "X-Org": null, "X-Team": { value: "core" } },
    });
    org.action = "keep";
    org.value = "other";
    expect(editBody(form).headers).toMatchObject({ "X-Org": { value: "other" } });
  });
  it("lets the prefix change along with a new secret value, and asks for no new secret to change nothing else", () => {
    const form = editForm(REMOTE);
    const auth = form.headers.find((row) => row.name === "Authorization")!;
    auth.action = "replace";
    auth.value = "t";
    auth.prefix = "Token ";
    expect(editBody(form)).toEqual({ headers: { Authorization: { secretValue: "t", prefix: "Token " } } });
    auth.prefix = "";
    expect(editBody(form)).toEqual({ headers: { Authorization: { secretValue: "t" } } });
  });
  it("requires the acknowledgement again when the address changes, about data", () => {
    const form = editForm(REMOTE);
    form.url = "https://other.example.com/mcp";
    expect(needsAck(form)).toBe(true);
    expect(validateForm(form)).toEqual({ ack: "errAckRemote" });
    form.ack = true;
    expect(validateForm(form)).toEqual({});
  });
  it("opens the edit form for a remote server and drops its test when the address changes", async () => {
    const edit = vi.fn().mockResolvedValue({ ok: true, value: { server: { ...REMOTE, url: "https://other.example.com/mcp" } } });
    const state = stateWith({ ...LIST, servers: [REMOTE] });
    const { ctl } = controller(fakeApi({ edit }), state);
    ctl.openEdit("gh");
    expect(state.mcp.form).toMatchObject({ mode: "edit", transport: "http", url: "https://mcp.example.com/mcp" });
    state.mcp.tests["gh"] = { phase: "done", runId: "r", outcome: { ...DONE, integrity: undefined } as never, pinning: false };
    state.mcp.pickers["gh"] = newPicker(TOOLS);
    ctl.syncForm({ url: "https://other.example.com/mcp", package: "", version: "", bin: "", ack: true, rows: state.mcp.form!.headers.map(({ key, name, kind, value, prefix }) => ({ key, name, kind, value, prefix })) });
    await ctl.submitForm();
    expect(edit).toHaveBeenCalledWith("gh", { url: "https://other.example.com/mcp" }, null);
    expect(state.mcp.tests["gh"]).toBeUndefined();
    expect(state.mcp.pickers["gh"]).toBeUndefined();
  });
});

describe("remote server: card and test", () => {
  it("enables Edit and Test and no longer says it cannot be edited", () => {
    const html = mcpView(stateWith({ ...LIST, servers: [REMOTE] }));
    expect(html).toContain("https://mcp.example.com/mcp");
    expect(html).toMatch(/data-mcp-edit="gh">/);
    expect(html).toMatch(/data-mcp-test="gh">/);
    expect(html).not.toContain("cannot be edited or tested");
    expect(html).not.toContain("not available yet");
  });
  it("keeps Test off only while a test runs", () => {
    const state = stateWith({ ...LIST, servers: [REMOTE] });
    state.mcp.tests["gh"] = { phase: "running", pinning: false };
    expect(mcpView(state)).toMatch(/data-mcp-test="gh" disabled>/);
  });
  it("shows a success without integrity: no integrity row, no pin button, and the picker", async () => {
    const { integrity: _integrity, ...noIntegrity } = DONE;
    const answers = [{ state: "done", runId: "r", ...noIntegrity }];
    const api = fakeApi({
      startTest: () => Promise.resolve({ ok: true, value: { runId: "r", state: "running" } }),
      testResult: () => Promise.resolve({ ok: true, value: answers.shift() as never }),
    });
    const state = stateWith({ ...LIST, servers: [REMOTE] });
    const { ctl } = controller(api, state);
    await ctl.startTest("gh");
    const html = mcpView(state);
    expect(html).toContain("Server: Docs v1.2.3");
    expect(html).toContain("2 tools");
    expect(html).not.toContain("data-pin");
    expect(html).not.toContain("Integrity");
    expect(html).toContain('data-tool="read_a"');
    // And Pin does nothing for it.
    const edit = vi.fn();
    const again = controller(fakeApi({ edit }), state);
    await again.ctl.pin("gh");
    expect(edit).not.toHaveBeenCalled();
  });
  it("translates each code a remote test answers with, and keeps the panel's detail", () => {
    const t = stringsFor(emptyState("en"));
    const cases: [string, string, string][] = [
      ["missing_secret", 'The secret "mcp.gh.Authorization" for the Authorization header is not set.', "A header's secret is not stored"],
      ["invalid_header", "The Authorization header cannot be sent.", "cannot be sent as it is"],
      ["upstream_changed", "The server redirected to https://other.example.com.", "Pontix does not follow redirects"],
      ["auth_failed", "The server answered 401.", "rejected the credentials"],
      ["timeout", "The server did not answer in time.", "did not answer in time"],
      ["upstream_unavailable", "Could not reach it.", "could not be reached"],
      ["test_failed", "The test could not be completed.", "could not be completed"],
    ];
    for (const [code, message, words] of cases) {
      const text = testFailureText(t, { code, message });
      expect(text, code).toContain(words);
      expect(text, code).toContain(message);
      expect(text, code).not.toContain(`(${code})`);
    }
    // A code with no words of its own keeps the generic line.
    expect(testFailureText(t, { code: "weird", message: "x" })).toBe("The test failed (weird): x");
  });
  it("shows the redirect's target in the card, escaped", async () => {
    const state = stateWith({ ...LIST, servers: [REMOTE] });
    state.mcp.tests["gh"] = {
      phase: "done",
      runId: "r",
      outcome: { ok: false, error: { code: "upstream_changed", message: "Redirected to <b>https://evil.example</b>." } },
      pinning: false,
    };
    const html = mcpView(state);
    expect(html).toContain("&lt;b&gt;https://evil.example&lt;/b&gt;");
    expect(html).not.toContain("<b>https://evil");
  });
  it("translates the refusals a remote form can meet, in both languages", () => {
    for (const locale of LOCALES) {
      const t = stringsFor(emptyState(locale));
      expect(refusalText(t, "bad_secret_name", "")).toBe(t.mcp.errSecretName);
      expect(refusalText(t, "no_credential_store", "")).toBe(t.mcp.errNoStore);
      expect(refusalText(t, "invalid_server", "headers would share one stored secret.")).toBe(`${t.mcp.errInvalidServer} headers would share one stored secret.`);
      expect(refusalText(t, "invalid_server", "")).toBe(t.mcp.errInvalidServer);
    }
  });
});

describe("source badges and i18n", () => {
  it("labels where a call came from", () => {
    const t = stringsFor(emptyState("en"));
    expect(sourceBadge({ module: "docs", tool: "x", source: "mcp-server" } as never, t)).toContain("MCP server: docs");
    expect(sourceBadge({ module: "idealista", tool: "x" } as never, t)).toContain("connector");
    expect(typeof activityView).toBe("function");
  });
  it("has every mcp string in every locale", () => {
    for (const locale of LOCALES) {
      const t = stringsFor(emptyState(locale));
      for (const value of Object.values(t.mcp)) expect(value).not.toBe("");
    }
  });
});

describe("folding a card's detail area", () => {
  function folding() {
    const state = stateWith();
    state.mcp.tests["docs"] = { phase: "done", runId: "r", outcome: DONE, pinning: false };
    state.mcp.pickers["docs"] = newPicker(TOOLS);
    const redraw = vi.fn();
    const ctl = createMcpController({ state, api: fakeApi(), t: () => stringsFor(state), toast: vi.fn(), redraw, sleep: () => Promise.resolve(), pollMs: 0 });
    return { state, ctl, redraw };
  }

  it("toggles the card without touching the test or the picker", () => {
    const { state, ctl, redraw } = folding();
    const test = state.mcp.tests["docs"];
    const picker = state.mcp.pickers["docs"];
    ctl.toggleCard("docs");
    expect(state.mcp.collapsed).toEqual(["docs"]);
    ctl.toggleCard("docs");
    expect(state.mcp.collapsed).toEqual([]);
    expect(redraw).toHaveBeenCalledTimes(2);
    expect(state.mcp.tests["docs"]).toBe(test);
    expect(state.mcp.pickers["docs"]).toBe(picker);
  });
  it("unfolds on an explicit Edit or Test", () => {
    const { state, ctl } = folding();
    ctl.toggleCard("docs");
    ctl.openEdit("docs");
    expect(state.mcp.collapsed).toEqual([]);
    ctl.toggleCard("docs");
    void ctl.startTest("docs");
    expect(state.mcp.collapsed).toEqual([]);
  });
  it("keeps what was typed when Edit unfolds a form already open", () => {
    const { state, ctl } = folding();
    ctl.openEdit("docs");
    state.mcp.form!.version = "9.9.9";
    ctl.toggleCard("docs");
    ctl.openEdit("docs");
    expect(state.mcp.collapsed).toEqual([]);
    expect(state.mcp.form?.version).toBe("9.9.9");
  });
  it("renders the test open, then folded with the action buttons instead", () => {
    const { state, ctl } = folding();
    const open = mcpView(state);
    expect(open).toContain('data-mcp-toggle="docs"');
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain("Pin this integrity");
    ctl.toggleCard("docs");
    const folded = mcpView(state);
    expect(folded).toContain('aria-expanded="false"');
    expect(folded).not.toContain("Pin this integrity");
    expect(folded).toContain('data-mcp-edit="docs"');
    expect(folded).toContain('data-mcp-test="docs"');
    expect(folded).toContain('data-mcp-remove="docs"');
  });
  it("keeps the header inert when there is nothing to fold", () => {
    expect(mcpView(stateWith())).not.toContain("data-mcp-toggle");
  });
});
