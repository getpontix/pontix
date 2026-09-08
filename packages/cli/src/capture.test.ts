import {
  defineAdapter,
  defineTool,
  type Adapter,
  type AdapterSession,
} from "@conduit/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { capture, collapse, formatReport, type FieldReport } from "./capture.js";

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
      tools: [{ name: "get_customer", ok: true }],
      fields: [{ mapper: "customer", field: "id", key: "id", candidates: ["id"], depth: 0 }],
    });

    expect(text).toContain("every field matched");
  });
})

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
});
