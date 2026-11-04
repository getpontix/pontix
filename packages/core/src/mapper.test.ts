import { describe, expect, it } from "vitest";
import { ConduitError } from "./errors.js";
import { applyMapper, recordMapping, type MapperSet } from "./mapper.js";

/**
 * The engine that turns a mapper definition into a mapped payload.
 *
 * What is being protected here is the split: a definition may say *where* a
 * value comes from, and may never say what happens to it. Every coercion is a
 * closed, tested case, because a definition that could carry an expression
 * would be a program arriving as data.
 */
const SET: MapperSet = {
  order: {
    kind: "object",
    describe: "An order in the response",
    fields: {
      id: { from: ["id", "order_id", "code"], as: "text", required: true },
      status: { from: ["status", "state"], as: "text" },
      totalEur: { from: ["total", "amount"], as: "money" },
      itemCount: { from: ["item_count", "lines"], as: "count" },
      cancellable: { from: ["cancellable", "can_cancel"], as: "boolean" },
    },
  },
  orderPage: {
    kind: "page",
    describe: "The order history response",
    rows: { from: ["results", "pedidos"], of: "order", into: "orders" },
    fields: { hasMore: { from: ["next", "next_page"], as: "present" } },
  },
};

const map = (name: string, payload: unknown, extra?: Record<string, unknown>) =>
  applyMapper(SET, name, payload, "test", extra);

describe("resolving a field from candidate keys", () => {
  it("takes the first candidate that carries a value", () => {
    // The point of a list: an undocumented API renames a field and the adapter
    // survives, because the old and new spellings are both listed.
    expect(map("order", { id: "a", status: "sent" })["id"]).toBe("a");
    expect(map("order", { order_id: "b" })["id"]).toBe("b");
    expect(map("order", { code: "c" })["id"]).toBe("c");
    expect(map("order", { order_id: "b", id: "a" })["id"]).toBe("a");
  });

  it("skips a candidate that is present but empty", () => {
    // A null is not an answer. Treating it as one would stop the search at a
    // field the service happens to send blank.
    expect(map("order", { id: null, order_id: "b" })["id"]).toBe("b");
  });

  it("reports a missing optional field as null rather than inventing one", () => {
    const mapped = map("order", { id: "a" });

    expect(mapped["status"]).toBeNull();
    expect(mapped["totalEur"]).toBeNull();
    expect(mapped["itemCount"]).toBeNull();
  });
});

describe("a required field that is gone is drift", () => {
  it("fails with the code that means the service changed", () => {
    let thrown: unknown;
    try {
      map("order", { identifier: "a", status: "sent" });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ConduitError);
    expect((thrown as ConduitError).code).toBe("upstream_changed");
  });

  it("names the keys it saw and never the values, which are personal data", () => {
    // An order payload carries names, addresses and payment details. The keys
    // are the correction anyway; the values are somebody's private life.
    let message = "";
    try {
      map("order", { identifier: "x", recipient: "Angel Ravelo", card: "4111111111111111" });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain("identifier, recipient, card");
    expect(message).not.toContain("Angel Ravelo");
    expect(message).not.toContain("4111111111111111");
  });

  it("says what it was reading, using the definition's own words", () => {
    expect(() => map("order", {})).toThrow(/An order in the response/);
  });
});

describe("coercions, which stay in code", () => {
  it("reads money written either way round", () => {
    // A Spanish service writes 1234.56 as "1.284,35". Getting this wrong
    // silently multiplies a total by a thousand.
    expect(map("order", { id: "a", total: "1.284,35" })["totalEur"]).toBe(1284.35);
    expect(map("order", { id: "a", total: "1,284.35" })["totalEur"]).toBe(1284.35);
    expect(map("order", { id: "a", total: "12,50" })["totalEur"]).toBe(12.5);
    expect(map("order", { id: "a", total: 12.5 })["totalEur"]).toBe(12.5);
  });

  it("leaves a single separator to Number rather than guessing", () => {
    // "1.234" is 1234 in Spain and 1.234 in English. There is no way to tell,
    // so it is not guessed at.
    expect(map("order", { id: "a", total: "1.234" })["totalEur"]).toBe(1.234);
  });

  it("refuses a value that is not money at all", () => {
    for (const total of ["", "  ", "n/a", {}, [], true]) {
      expect(map("order", { id: "a", total })["totalEur"], JSON.stringify(total)).toBeNull();
    }
  });

  it("counts either an explicit number or the length of a list", () => {
    expect(map("order", { id: "a", item_count: 27 })["itemCount"]).toBe(27);
    expect(map("order", { id: "a", lines: [1, 2, 3] })["itemCount"]).toBe(3);
    expect(map("order", { id: "a", item_count: 2.5 })["itemCount"]).toBeNull();
  });

  it("turns a number into text, because an id may arrive either way", () => {
    expect(map("order", { id: 9001 })["id"]).toBe("9001");
  });

  it("reads a flag, keeping a no apart from a silence", () => {
    // The distinction `present` cannot make: it answers true for any value
    // that exists, so a field whose `false` is the answer — an order that
    // cannot be cancelled, a plan that cannot be edited — would come back
    // saying the opposite of what the service said.
    expect(map("order", { id: "a", cancellable: false })["cancellable"]).toBe(false);
    expect(map("order", { id: "a", cancellable: true })["cancellable"]).toBe(true);
    // Not reported at all is neither yes nor no.
    expect(map("order", { id: "a" })["cancellable"]).toBeNull();
  });

  it("reads a flag an API wrote as text, and only where it is unambiguous", () => {
    expect(map("order", { id: "a", cancellable: "false" })["cancellable"]).toBe(false);
    expect(map("order", { id: "a", cancellable: "true" })["cancellable"]).toBe(true);
    // Somebody's convention, not a boolean: guessing which way "1" or "no"
    // goes is how a connector tells a member the opposite of the truth.
    for (const raw of ["1", "0", "yes", "no", "TRUE", 1, 0, [], {}]) {
      expect(map("order", { id: "a", cancellable: raw })["cancellable"], JSON.stringify(raw))
        .toBeNull();
    }
  });

  it("reads presence as presence, not as truth", () => {
    // A pagination cursor means something by existing. Its value is a URL
    // nobody downstream should read.
    expect(map("orderPage", { results: [], next: "http://x/?page=2" })["hasMore"]).toBe(true);
    expect(map("orderPage", { results: [], next: null })["hasMore"]).toBe(false);
    expect(map("orderPage", { results: [] })["hasMore"]).toBe(false);
  });
});

describe("an envelope of rows", () => {
  it("finds the rows under any candidate envelope key", () => {
    // This is the drift that motivated the whole design: `results` became
    // `pedidos`, and adding one key to a definition fixed it.
    expect(map("orderPage", { results: [{ id: "a" }] })["orders"]).toHaveLength(1);
    expect(map("orderPage", { pedidos: [{ id: "a" }] })["orders"]).toHaveLength(1);
  });

  it("accepts a bare array, in case the endpoint is not paginated", () => {
    expect(map("orderPage", [{ id: "a" }, { id: "b" }])["orders"]).toHaveLength(2);
  });

  it("maps each row with the mapper the definition names", () => {
    const [first] = map("orderPage", { results: [{ id: "a", total: "9,99" }] })[
      "orders"
    ] as Record<string, unknown>[];

    expect(first?.["totalEur"]).toBe(9.99);
  });

  it("is drift when the rows are not where any candidate says", () => {
    expect(() => map("orderPage", { count: 1, filas: [] })).toThrow(/Keys received: count, filas/);
  });

  it("carries values the caller supplies, which no upstream key can rename", () => {
    // The page number is what was asked for, not what was answered.
    expect(map("orderPage", { results: [] }, { page: 3 })["page"]).toBe(3);
  });
});

describe("a definition that names a mapper which does not exist", () => {
  it("fails as a bug, not as the service changing shape", () => {
    // Deliberately a plain Error. Reporting this as `upstream_changed` would
    // send someone to inspect a service that is behaving perfectly, and the
    // runtime turns an unrecognised error into a fixed sentence that leaks
    // nothing.
    let thrown: unknown;
    try {
      map("nope", {});
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(ConduitError);
    expect((thrown as Error).message).toContain('no mapper named "nope"');
  });
});

describe("a value that is nested on one route and flat on another", () => {
  const NESTED: MapperSet = {
    match: {
      kind: "object",
      describe: "A match in the response",
      fields: {
        id: { from: ["id"], as: "text", required: true },
        venue: {
          in: [["tenant", "venue", "club"]],
          from: ["tenant_name", "name"],
          as: "text",
          or: { from: ["venue_name", "tenantName"], as: "text" },
        },
        court: { in: [["resource", "court"]], from: ["name"], as: "text" },
        deep: { in: [["a"], ["b"]], from: ["c"], as: "text" },
        level: { from: ["level_value", "rating"], as: "number" },
      },
    },
  };
  const map = (payload: unknown) => applyMapper(NESTED, "match", payload, "test");

  it("descends through any of the container's candidate names", () => {
    expect(map({ id: "1", tenant: { name: "Padel Uno" } })["venue"]).toBe("Padel Uno");
    expect(map({ id: "1", club: { tenant_name: "Padel Uno" } })["venue"]).toBe("Padel Uno");
  });

  it("falls back to the flat spelling, read from the original payload", () => {
    // The fallback is resolved against the whole payload, not the container.
    // Resolving it inside the container would make it useless — the container
    // is exactly what was missing.
    expect(map({ id: "1", venue_name: "Padel Dos" })["venue"]).toBe("Padel Dos");
  });

  it("prefers the nested spelling when both are present", () => {
    expect(map({ id: "1", tenant: { name: "Nested" }, venue_name: "Flat" })["venue"]).toBe("Nested");
  });

  it("reports null when neither spelling is there, rather than failing", () => {
    // An optional field that moved is not drift; only a required one is.
    expect(map({ id: "1" })["venue"]).toBeNull();
    expect(map({ id: "1", tenant: {} })["venue"]).toBeNull();
  });

  it("stops descending instead of throwing when a level is missing", () => {
    expect(map({ id: "1", resource: "just a string" })["court"]).toBeNull();
    expect(map({ id: "1" })["court"]).toBeNull();
  });

  it("descends more than one level", () => {
    expect(map({ id: "1", a: { b: { c: "deep" } } })["deep"]).toBe("deep");
    expect(map({ id: "1", a: { b: {} } })["deep"]).toBeNull();
  });

  it("reads a plain number, which arrives as a number or as a string", () => {
    // Distinct from `money`: no thousands separators to disambiguate, so a
    // level of "3.5" is 3.5 and never 35.
    expect(map({ id: "1", level_value: 3.5 })["level"]).toBe(3.5);
    expect(map({ id: "1", level_value: "3.5" })["level"]).toBe(3.5);
    expect(map({ id: "1", rating: "  7 " })["level"]).toBe(7);
    expect(map({ id: "1", level_value: "high" })["level"]).toBeNull();
    expect(map({ id: "1", level_value: "" })["level"]).toBeNull();
  });

  it("is not money, and the difference is thousands separators", () => {
    // These two coercions agree on everything a plain number looks like, so
    // the only assertion that tells them apart is a grouped value. `money`
    // reads "1.234,56" as 1284.35-style grouping; a rating is never written
    // that way, and accepting it would turn a level of 1.234 into 1234.
    expect(map({ id: "1", level_value: "1.234,56" })["level"]).toBeNull();
    expect(map({ id: "1", level_value: "1,234.56" })["level"]).toBeNull();
    expect(map({ id: "1", level_value: "3,5" })["level"]).toBeNull();
  });
});

describe("recording which key a field actually read from", () => {
  it("reports the candidate that hit, so a list can be collapsed", async () => {
    // The point of the whole exercise: after one real call you know that
    // `customer_id` is the name, and the other four candidates are noise.
    const { observed } = await recordMapping(async () =>
      applyMapper(SET, "order", { order_id: "b", state: "sent" }, "test"),
    );

    const forId = observed.find((o) => o.field === "id");
    expect(forId?.key).toBe("order_id");
    expect(forId?.candidates).toEqual(["id", "order_id", "code"]);
    expect(forId?.depth).toBe(0);
    expect(observed.find((o) => o.field === "status")?.key).toBe("state");
  });

  it("says when nothing matched, which is the field that needs attention", async () => {
    const { observed } = await recordMapping(async () =>
      applyMapper(SET, "order", { id: "a" }, "test"),
    );

    expect(observed.find((o) => o.field === "totalEur")?.key).toBeUndefined();
  });

  it("records key names and never a value", async () => {
    // This runs against a live account, where a response carries a name, an
    // address and payment details. Nothing of the sort may be observed to
    // learn a field name.
    const { observed } = await recordMapping(async () =>
      applyMapper(
        SET,
        "order",
        // Not "sent" for the status, although that is the natural word: a
        // field that matches nothing records the keys that were there under
        // `present`, and "present" contains "sent", so the check below would
        // fail on the recorder's own vocabulary rather than on a leak.
        { id: "9001", state: "dispatched", total: "1.284,35", item_count: 27 },
        "test",
      ),
    );

    const serialised = JSON.stringify(observed);
    for (const value of ["9001", "dispatched", "1.284,35", "27"]) {
      expect(serialised, value).not.toContain(value);
    }
  });

  it("reports the key that answered, even when a fallback answered", async () => {
    const nested: MapperSet = {
      match: {
        kind: "object",
        describe: "A match",
        fields: {
          venue: {
            in: [["tenant"]],
            from: ["name"],
            as: "text",
            or: { from: ["venue_name"], as: "text" },
          },
        },
      },
    };

    const { observed } = await recordMapping(async () =>
      applyMapper(nested, "match", { venue_name: "Padel Dos" }, "test"),
    );

    expect(observed.find((o) => o.field === "venue")?.key).toBe("venue_name");
  });

  it("switches itself off, so nothing observes a later call", async () => {
    // Ambient state that could be left on would turn every subsequent mapping
    // into a recording nobody asked for.
    await recordMapping(async () => applyMapper(SET, "order", { id: "a" }, "test"));

    const { observed } = await recordMapping(async () => undefined);

    expect(observed).toEqual([]);
  });
});

describe("knowing which rule answered, not just that one did", () => {
  const NESTED: MapperSet = {
    match: {
      kind: "object",
      describe: "A match",
      fields: {
        venue: {
          in: [["tenant"]],
          from: ["tenant_name", "name"],
          as: "text",
          or: { from: ["tenant_name", "venue_name"], as: "text" },
        },
      },
    },
  };
  const observe = (payload: unknown) =>
    recordMapping(async () => applyMapper(NESTED, "match", payload, "test"));

  it("reports depth 0 when the field's own rule answered", async () => {
    const { observed } = await observe({ tenant: { name: "Nested" } });

    expect(observed[0]?.depth).toBe(0);
    expect(observed[0]?.key).toBe("name");
  });

  it("reports depth 1 when the fallback answered", async () => {
    // The same key name appears in both rules here, deliberately: without a
    // depth, a caller cannot tell them apart — and a tool that collapses
    // candidate lists trims the wrong rule, leaving a definition that works by
    // accident and says the wrong thing about why.
    const { observed } = await observe({ tenant_name: "Flat" });

    expect(observed[0]?.key).toBe("tenant_name");
    expect(observed[0]?.depth).toBe(1);
  });

  it("reports the fallback's own candidates, not the field's", async () => {
    const { observed } = await observe({ venue_name: "Flat" });

    expect(observed[0]?.candidates).toEqual(["tenant_name", "venue_name"]);
  });
});
