import {
  applyMapper,
  defineAdapter,
  defineTool,
  PontixError,
  type Adapter,
  type AdapterSession,
  type MapperSet,
} from "@pontix/core";
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { capture, collapse, formatReport, writeCollapsed, type FieldReport } from "./capture.js";

/**
 * `collapse` rewrites a connector's definition file, so what it must never do
 * is lose something. A field it collapses wrongly is a connector that stops
 * working, and the file it rewrites is the only record of the candidate names
 * somebody worked out by watching traffic.
 */
const DEFINITIONS = JSON.stringify(
  {
    $comment: "kept",
    customer: {
      kind: "object",
      describe: "The customer response",
      fields: {
        id: { from: ["id", "customer_id", "customerId"], as: "text", required: true },
        postalCode: { from: ["postal_code", "cp"], as: "text" },
      },
    },
    orderPage: {
      kind: "page",
      describe: "The order history response",
      rows: { from: ["results", "data"], of: "order", into: "orders" },
      fields: { hasMore: { from: ["next", "next_page"], as: "present" } },
    },
  },
  null,
  2,
);

const report = (fields: FieldReport[]) => JSON.parse(collapse(DEFINITIONS, fields));

describe("collapsing candidate lists to the name that hit", () => {
  it("keeps only the key a live call actually read from", () => {
    const after = report([
      { mapper: "customer", field: "id", key: "customer_id", candidates: ["id", "customer_id"], depth: 0 },
    ]);

    expect(after.customer.fields.id.from).toEqual(["customer_id"]);
  });

  it("leaves a field nothing matched completely alone", () => {
    // Collapsing it would replace a guess that might still be right with an
    // empty one that cannot be. A field the service did not send this time is
    // not a field that does not exist.
    const after = report([
      { mapper: "customer", field: "postalCode", candidates: ["postal_code", "cp"], depth: 0 },
    ]);

    expect(after.customer.fields.postalCode.from).toEqual(["postal_code", "cp"]);
  });

  it("refuses a key that is not one of the candidates", () => {
    // A report that disagrees with the file is a bug somewhere, and the safe
    // response is to change nothing rather than write a name from an unknown
    // source into a connector.
    const after = report([
      { mapper: "customer", field: "id", key: "unexpected", candidates: ["id"], depth: 0 },
    ]);

    expect(after.customer.fields.id.from).toEqual(["id", "customer_id", "customerId"]);
  });

  it("keeps everything it was not asked to change", () => {
    const after = report([
      { mapper: "customer", field: "id", key: "id", candidates: ["id", "customer_id"], depth: 0 },
    ]);

    expect(after.$comment).toBe("kept");
    expect(after.customer.describe).toBe("The customer response");
    expect(after.customer.fields.id.required).toBe(true);
    expect(after.orderPage.rows.from).toEqual(["results", "data"]);
    expect(after.orderPage.fields.hasMore.from).toEqual(["next", "next_page"]);
  });

  it("collapses a field inside a page mapper's own envelope fields", () => {
    const after = report([
      { mapper: "orderPage", field: "hasMore", key: "next_page", candidates: ["next", "next_page"], depth: 0 },
    ]);

    expect(after.orderPage.fields.hasMore.from).toEqual(["next_page"]);
  });

  it("survives a report naming something the file does not have", () => {
    // The report comes from a running connector and the file from disk; they
    // can disagree after an edit, and that must not throw away the file.
    expect(() =>
      report([
        { mapper: "nope", field: "id", key: "id", candidates: ["id"], depth: 0 },
        { mapper: "customer", field: "absent", key: "x", candidates: ["x"], depth: 0 },
      ]),
    ).not.toThrow();
    expect(report([{ mapper: "nope", field: "id", key: "id", candidates: ["id"], depth: 0 }]).$comment).toBe(
      "kept",
    );
  });
});

describe("the report a person reads once and acts on", () => {
  it("says which fields need a look before anything is written", () => {
    const text = formatReport({
      module: "mercadona",
      login: { ok: true },
      tools: [{ name: "get_customer", ok: true }],
      fields: [
        { mapper: "customer", field: "id", key: "customer_id", candidates: ["id", "customer_id"], depth: 0 },
        {
          mapper: "customer",
          field: "postalCode",
          candidates: ["postal_code", "cp"],
          depth: 0,
          present: ["cp_code", "city"],
        },
      ],
    });

    expect(text).toContain("customer_id");
    expect(text).toContain("tried: postal_code, cp");
    // The half that turns a dead end into a one-word fix: what the payload
    // actually had. Key names only, which is why it is safe to print.
    expect(text).toContain("it has: cp_code, city");
    expect(text).toContain("1 field(s) matched nothing");
  });

  it("says so plainly when everything matched", () => {
    const text = formatReport({
      module: "mercadona",
      login: { ok: true },
      tools: [{ name: "get_customer", ok: true }],
      fields: [{ mapper: "customer", field: "id", key: "id", candidates: ["id"], depth: 0 }],
    });

    expect(text).toContain("every field matched");
  });
})

describe("the login, which is a response like any other", () => {
  const LOGIN: MapperSet = {
    token: {
      kind: "object",
      describe: "The login response",
      fields: {
        access: { from: ["access_token", "accessToken", "token"], as: "text", required: true },
        userId: { from: ["user_id", "userId"], as: "text" },
      },
    },
  };

  /** A connector whose login maps a payload, as both real ones now do. */
  function adapterLoggingIn(payload: unknown): Adapter<AdapterSession> {
    return defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: { fields: [] },
      tools: [
        defineTool<AdapterSession, z.ZodObject<Record<string, never>>>({
          name: "read_thing",
          description: "read_thing",
          input: z.object({}),
          readOnly: true,
          async execute() {
            return {};
          },
        }),
      ],
      async createSession() {
        return {
          // The token is resolved lazily, so the healthcheck is what first
          // asks for one — which is why capture wraps the healthcheck.
          async healthcheck() {
            applyMapper(LOGIN, "token", payload, "probe");
          },
          async close() {},
        };
      },
    });
  }

  it("reports which candidate the login actually read from", async () => {
    // The field names in a login are the least confirmed in a connector —
    // nobody captures a login twice — and they used to be the only ones this
    // command could not see, because they were arrays in code.
    const result = await capture(adapterLoggingIn({ accessToken: "a", userId: "u" }), {}, "error");

    expect(result.fields.find((f) => f.field === "access")?.key).toBe("accessToken");
    expect(result.fields.find((f) => f.field === "userId")?.key).toBe("userId");
  });

  it("reports a login it could not read, instead of ending the run with an error", async () => {
    // This is the case the command exists for, and it used to be the one case
    // it went quiet on: a required field missing throws out of the login, and
    // the observations went with it. What is left is a bare message and no
    // report — for the response whose names are least confirmed of all.
    const result = await capture(adapterLoggingIn({ jwt: "a", subject: "u" }), {}, "error");
    const access = result.fields.find((f) => f.field === "access");

    expect(result.login.ok).toBe(false);
    expect(result.login.problem).toContain("jwt, subject");
    // Key names only, which is why it is safe to print a login's shape at all.
    expect(access?.key).toBeUndefined();
    expect(access?.present).toEqual(["jwt", "subject"]);
  });

  it("runs no tool once the login was refused", async () => {
    // Without a session every tool repeats the same authentication error, and
    // four copies of it against a live account is noise with a cost.
    const result = await capture(adapterLoggingIn({ jwt: "a" }), {}, "error");

    expect(result.tools).toEqual([]);
    expect(formatReport(result)).toContain("no tool was run");
  });

  it("still reports the tools when a login is observed too", async () => {
    // The login's observations are merged into the same report, not returned
    // instead of it: a run that reported one and dropped the other would look
    // like a connector with no tools.
    const result = await capture(adapterLoggingIn({ accessToken: "a", userId: "u" }), {}, "error");

    expect(result.tools.map((tool) => tool.name)).toEqual(["read_thing"]);
    expect(result.fields.some((field) => field.mapper === "token")).toBe(true);
  });
});

describe("what a capture run is allowed to touch", () => {
  /** Counts what actually ran, so a write can be shown not to have. */
  function adapterWith(ran: string[]): Adapter<AdapterSession> {
    const tool = (name: string, readOnly: boolean) =>
      defineTool<AdapterSession, z.ZodObject<Record<string, never>>>({
        name,
        description: name,
        input: z.object({}),
        readOnly,
        async execute() {
          ran.push(name);
          return {};
        },
      });

    return defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: { fields: [] },
      tools: [tool("read_thing", true), tool("erase_thing", false)],
      async createSession() {
        return { async healthcheck() {}, async close() {} };
      },
    });
  }

  it("runs read-only tools and never a write, on a real account", async () => {
    // The one command here that touches a live service. A capture run is
    // trying to learn a response's shape; changing anything on the way would
    // be unforgivable, and `--allow-writes` is not even offered.
    const ran: string[] = [];

    const report = await capture(adapterWith(ran), {}, "warn");

    expect(ran).toEqual(["read_thing"]);
    expect(report.tools.map((tool) => tool.name)).toEqual(["read_thing"]);
  });

  it("skips a tool that needs a person's input instead of inventing it or failing the run", async () => {
    // A search needs a query. Making one up would search somebody's account
    // for something they never asked about; throwing ended the whole run.
    const ran: string[] = [];
    const search = defineTool<AdapterSession, z.ZodObject<{ query: z.ZodString }>>({
      name: "search_thing",
      description: "search_thing",
      input: z.object({ query: z.string() }),
      readOnly: true,
      async execute() {
        ran.push("search_thing");
        return {};
      },
    });
    const base = adapterWith(ran);
    const adapter = defineAdapter<AdapterSession>({ ...base, tools: [search, ...base.tools] });

    const report = await capture(adapter, {}, "warn");

    expect(ran).toEqual(["read_thing"]);
    expect(report.tools[0]).toEqual({ name: "search_thing", ok: true, empty: true, needsInput: true });
    expect(formatReport(report)).toContain("skipped: it needs input from a person");
  });

  it("closes the session even when a tool throws", async () => {
    let closed = false;
    const adapter = defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: { fields: [] },
      tools: [
        defineTool<AdapterSession, z.ZodObject<Record<string, never>>>({
          name: "read_thing",
          description: "read",
          input: z.object({}),
          readOnly: true,
          async execute() {
            throw new Error("upstream said no");
          },
        }),
      ],
      async createSession() {
        return {
          async healthcheck() {},
          async close() {
            closed = true;
          },
        };
      },
    });

    // A session left open holds a token for an account this run only borrowed.
    const report = await capture(adapter, {}, "warn");

    expect(closed).toBe(true);
    expect(report.tools[0]?.ok).toBe(false);
    expect(report.tools[0]?.problem).toContain("upstream said no");
  });

  it("carries the PontixError code of a failure, and none for a plain error", async () => {
    const failing = (name: string, error: Error) =>
      defineTool<AdapterSession, z.ZodObject<Record<string, never>>>({
        name,
        description: "read",
        input: z.object({}),
        readOnly: true,
        async execute() {
          throw error;
        },
      });
    const adapter = defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: { fields: [] },
      tools: [
        failing("limited", new PontixError("rate_limited", "slow down")),
        failing("plain", new Error("schema said no")),
      ],
      async createSession() {
        return { async healthcheck() {}, async close() {} };
      },
    });

    const report = await capture(adapter, {}, "warn");

    expect(report.tools[0]).toMatchObject({ name: "limited", ok: false, code: "rate_limited" });
    expect(report.tools[1]?.code).toBeUndefined();
  });

  it("carries the code of a login that was refused", async () => {
    const adapter = defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: { fields: [] },
      tools: [],
      async createSession() {
        return {
          async healthcheck() {
            throw new PontixError("upstream_unavailable", "503");
          },
          async close() {},
        };
      },
    });

    const report = await capture(adapter, {}, "warn");

    expect(report.login).toMatchObject({ ok: false, code: "upstream_unavailable" });
  });
});

describe("where a capture run gets its credentials", () => {
  const ENV = { PONTIX_PROBE_PASSWORD: "from-env" };
  const STORE = {
    get: (module: string, field: string) =>
      module === "probe" && field === "password" ? "from-store" : undefined,
  };

  /** Records which value the session was handed, never printing it anywhere. */
  function adapterNeedingPassword(seen: { value?: string | undefined }): Adapter<AdapterSession> {
    return defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: {
        fields: [
          { name: "password", env: "PONTIX_PROBE_PASSWORD", description: "", secret: true, required: true },
        ],
      },
      tools: [],
      async createSession(context) {
        seen.value = context.credentials["password"];
        return { async healthcheck() {}, async close() {} };
      },
    });
  }

  it("resolves a credential that exists only in the store", async () => {
    // The regression: `check` and `serve` read the store, `capture` read the
    // environment alone and refused with "Missing required credentials" on a
    // machine where `check` answered ok from the very same store.
    const seen: { value?: string | undefined } = {};

    const result = await capture(adapterNeedingPassword(seen), {}, "error", STORE);

    expect(result.login.ok).toBe(true);
    expect(seen.value).toBe("from-store");
  });

  it("prefers the store over the environment, which is resolveCredentials' own order", async () => {
    // Pinned from `resolveCredentials`: `stored ?? env[field.env]`. A capture
    // that read the other way round would learn field names from an account
    // `check` and `serve` never use.
    const seen: { value?: string | undefined } = {};

    await capture(adapterNeedingPassword(seen), ENV, "error", STORE);

    expect(seen.value).toBe("from-store");
  });

  it("still works from the environment alone when there is no store", async () => {
    const seen: { value?: string | undefined } = {};

    await capture(adapterNeedingPassword(seen), ENV, "error");
    expect(seen.value).toBe("from-env");

    // And a store that does not hold the value falls back to the environment.
    const other: { value?: string | undefined } = {};
    await capture(adapterNeedingPassword(other), ENV, "error", { get: () => undefined });
    expect(other.value).toBe("from-env");
  });

  describe("a credential the login rotates", () => {
    function rotatingProbe(): Adapter<AdapterSession> {
      return defineAdapter<AdapterSession>({
        id: "probe",
        displayName: "Probe",
        homepage: "https://example.test",
        sourceKind: "private_api",
        category: "other",
        credentials: {
          fields: [{ name: "password", env: "PONTIX_PROBE_PASSWORD", description: "", secret: true, required: true }],
        },
        tools: [],
        async createSession(context) {
          return {
            async healthcheck() {
              await context.persistCredential("password", "rotated");
            },
            async close() {},
          };
        },
      });
    }

    it("is saved to the store, as a running server would", async () => {
      const writer = { set: vi.fn() };

      await capture(rotatingProbe(), {}, "error", STORE, undefined, writer);

      expect(writer.set).toHaveBeenCalledWith("probe", "password", "rotated");
    });

    it("is refused when the field's value came from the environment", async () => {
      const writer = { set: vi.fn() };

      await capture(rotatingProbe(), ENV, "error", { get: () => undefined }, undefined, writer);

      expect(writer.set).not.toHaveBeenCalled();
    });
  });

  it("still refuses, naming the variable and never a value, when neither has it", async () => {
    const seen: { value?: string | undefined } = {};

    await expect(capture(adapterNeedingPassword(seen), {}, "error", { get: () => undefined })).rejects.toThrow(
      /Missing required credentials: PONTIX_PROBE_PASSWORD/,
    );
    expect(seen.value).toBeUndefined();
  });
});

describe("capturing another account", () => {
  const STORE = {
    get: (_module: string, field: string, account?: string) =>
      field === "password" ? (account === undefined ? "primary-pw" : `${account}-pw`) : undefined,
  };

  function adapterNeedingPassword(seen: { value?: string | undefined }): Adapter<AdapterSession> {
    return defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: {
        fields: [{ name: "password", env: "PONTIX_PROBE_PASSWORD", description: "", secret: true, required: true }],
      },
      tools: [],
      async createSession(context) {
        seen.value = context.credentials["password"];
        return { async healthcheck() {}, async close() {} };
      },
    });
  }

  it("resolves that account's credentials and names it in the report header and JSON", async () => {
    const seen: { value?: string | undefined } = {};

    const report = await capture(adapterNeedingPassword(seen), {}, "error", STORE, "work");

    expect(seen.value).toBe("work-pw");
    expect(report.account).toBe("work");
    expect(formatReport(report).split("\n")[0]).toBe("probe (account work)");
    expect(JSON.parse(JSON.stringify(report))).toMatchObject({ module: "probe", account: "work" });
  });

  it("leaves the primary's report exactly as it was", async () => {
    const seen: { value?: string | undefined } = {};

    const report = await capture(adapterNeedingPassword(seen), {}, "error", STORE);

    expect(seen.value).toBe("primary-pw");
    expect(report).not.toHaveProperty("account");
    expect(formatReport(report).split("\n")[0]).toBe("probe");
  });
});

describe("writing collapsed definitions", () => {
  let dir: string;
  let path: string;

  /** A deliberately compact hand format, which `JSON.stringify(_, null, 2)` would explode. */
  const COMPACT =
    '{\n  "customer": {\n    "kind": "object",\n    "describe": "d",\n' +
    '    "fields": { "id": { "from": ["customer_id"], "as": "text" }, "zip": { "from": ["cp", "postal_code"], "as": "text" } }\n  }\n}\n';
  const hit = (key: string, field = "id", candidates: string[] = [key]): FieldReport => ({
    mapper: "customer",
    field,
    key,
    candidates,
    depth: 0,
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "conduit-capture-"));
    path = join(dir, "mappers.json");
    writeFileSync(path, COMPACT);
    // An old mtime, so a rewrite shows up even on a coarse-grained clock.
    utimesSync(path, new Date(2000, 0, 1), new Date(2000, 0, 1));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("writes nothing when every list already holds the one spelling that matched", () => {
    // The observed failure: 119 lines of diff on adapters/gcal/mappers.json, all
    // of it reformatting, none of it a change to a candidate list.
    const before = statSync(path).mtimeMs;

    const outcome = writeCollapsed(path, COMPACT, [hit("customer_id")]);

    expect(outcome).toBe("unchanged");
    expect(readFileSync(path, "utf8")).toBe(COMPACT);
    expect(statSync(path).mtimeMs).toBe(before);
  });

  it("counts pure reformatting as no change, not as a collapse", () => {
    // Same content, different bytes: what the input looks like once parsed and
    // re-serialised is what the output is compared with.
    const outcome = writeCollapsed(path, JSON.stringify(JSON.parse(COMPACT)), [hit("customer_id")]);

    expect(outcome).toBe("unchanged");
    expect(readFileSync(path, "utf8")).toBe(COMPACT);
  });

  it("writes nothing when the report matched nothing at all", () => {
    expect(writeCollapsed(path, COMPACT, [])).toBe("unchanged");
    expect(readFileSync(path, "utf8")).toBe(COMPACT);
  });

  it("still writes when a list genuinely collapses, exactly as collapse returns it", () => {
    const fields = [hit("postal_code", "zip", ["cp", "postal_code"])];

    const outcome = writeCollapsed(path, COMPACT, fields);

    expect(outcome).toBe("collapsed");
    expect(readFileSync(path, "utf8")).toBe(collapse(COMPACT, fields));
    expect(JSON.parse(readFileSync(path, "utf8")).customer.fields.zip.from).toEqual(["postal_code"]);
  });
});
