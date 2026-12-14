import { describe, expect, it, vi } from "vitest";
import type { McpApi, McpResult } from "./mcp-api.js";
import { createMcpController } from "./mcp-controller.js";
import { LOCALES } from "./i18n.js";
import { emptyState, stringsFor, type AppState } from "./state.js";
import { MCP_CATALOG } from "./mcp-catalog.js";
import {
  addBody,
  catalogBody,
  catalogForm,
  editBody,
  editForm,
  groupCount,
  newForm,
  newPicker,
  pickerSummary,
  toolGroups,
  validateForm,
  type McpListAnswer,
  type McpServerView,
  type TestedTool,
} from "./mcp-types.js";
import { activityView, sourceBadge } from "./views/activity.js";
import { mcpDialogMarkup, mcpView } from "./views/mcp.js";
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

describe("add form", () => {
  it("warns about third-party code and requires the acknowledgement", () => {
    const state = stateWith();
    state.mcp.form = newForm();
    const html = mcpView(state);
    expect(html).toContain("Third-party code.");
    expect(html).toContain("data-mcp-ack");
    expect(html).toContain("disabled> The service offers its own MCP server at a URL");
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
    form.env.push({ key: 9, name: "bad name", kind: "secret", value: "", existing: null, secretSet: false, action: "replace" });
    expect(validateForm(form)).toEqual({ "env:9": "errEnvName" });
  });
  it("builds the body with secrets as secretValue", () => {
    const form = newForm();
    Object.assign(form, { id: "docs", package: "@acme/docs", version: "1.0.0", bin: "docs", ack: true });
    form.env.push({ key: 1, name: "TOKEN", kind: "secret", value: "s3", existing: null, secretSet: false, action: "replace" });
    form.env.push({ key: 2, name: "MODE", kind: "value", value: "x", existing: null, secretSet: false, action: "replace" });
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

describe("catalog chooser and form", () => {
  const dokploy = MCP_CATALOG.find((entry) => entry.id === "dokploy")!;

  it("Add opens a chooser with Dokploy and Custom, and the custom form is one click away", () => {
    const { ctl, state } = controller(fakeApi());
    ctl.openAdd();
    expect(state.mcp.form).toBeNull();
    const html = mcpView(state);
    expect(html).toContain('data-mcp-entry="dokploy"');
    expect(html).toContain("data-mcp-pick=\"dokploy\"");
    expect(html).toContain("https://github.com/Dokploy/mcp");
    expect(html).toContain("Custom (advanced)");
    expect(html).toContain("data-mcp-custom");
    expect(html).toMatch(/data-mcp-add disabled/);
    ctl.openCustom();
    expect(state.mcp.chooser).toBe(false);
    expect(state.mcp.form?.catalog).toBeNull();
    expect(mcpView(state)).toContain('data-mcp-f="package"');
  });
  it("the chooser reads in Spanish too", () => {
    const state = stateWith(LIST, "es");
    state.mcp.chooser = true;
    const html = mcpView(state);
    expect(html).toContain("Gestiona desde tu IA");
    expect(html).toContain("Personalizado (avanzado)");
  });
  it("choosing an entry opens the short form: name prefilled, defaults filled, key hidden", () => {
    const { ctl, state } = controller(fakeApi());
    ctl.openAdd();
    ctl.openCatalog("dokploy");
    expect(state.mcp.chooser).toBe(false);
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
    ctl.openAdd();
    ctl.openCustom();
    await ctl.submitForm();
    expect(add).not.toHaveBeenCalled();
    expect(mcpView(state)).toContain('role="alert"');
  });
  it("shows the API's refusal in the form", async () => {
    const add = vi.fn().mockResolvedValue({ ok: false, status: 409, error: "id_taken_by_connector", message: "" });
    const { ctl, state } = controller(fakeApi({ add }));
    ctl.openAdd();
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
    state.mcp.form.env.push({ key: 1, name: "TOKEN", kind: "secret", value: "typed", existing: null, secretSet: false, action: "replace" });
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
