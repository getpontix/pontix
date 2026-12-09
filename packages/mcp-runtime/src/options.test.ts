import { describe, expect, it } from "vitest";
import { parseWriteGrant, refusal, registrable, type ServeOptions } from "./options.js";
import { servedToolNames } from "./startup.js";

/**
 * What `--allow-writes` opens, decided one tool at a time.
 *
 * The predicate is tested on its own because everything else — registering,
 * the status report, the log line saying why a tool is missing — is a reading
 * of its answer. If it is wrong, all of them are wrong together.
 */

const READ = { readOnly: true } as const;
const WRITE = { readOnly: false } as const;

const basket = { moduleId: "mercadona", qualifiedName: "mercadona_add_to_cart", toolName: "add_to_cart" } as const;
const checkout = { moduleId: "mercadona", qualifiedName: "mercadona_pay_for_cart", toolName: "pay_for_cart" } as const;
const event = { moduleId: "google-calendar", qualifiedName: "google-calendar_create_event", toolName: "create_event" } as const;

const allow = (allowWrites: ServeOptions["allowWrites"]): ServeOptions => ({ allowWrites });

describe("registrable", () => {
  it("never gates a read-only tool on the write permission", () => {
    expect(registrable(READ, basket, {})).toBe(true);
    expect(registrable(READ, basket, allow(false))).toBe(true);
    expect(registrable(READ, basket, allow(["some-other-module"]))).toBe(true);
  });

  it("keeps write tools off by default", () => {
    expect(registrable(WRITE, basket, {})).toBe(false);
    expect(registrable(WRITE, basket, allow(false))).toBe(false);
  });

  it("treats bare allowWrites as every write tool in every module, as it always did", () => {
    // The backward-compatibility guarantee. `true` is what the bare flag has
    // always produced, and it must not start meaning anything narrower.
    expect(registrable(WRITE, basket, allow(true))).toBe(true);
    expect(registrable(WRITE, checkout, allow(true))).toBe(true);
    expect(registrable(WRITE, event, allow(true))).toBe(true);
  });

  it("opens every write tool of a module named by its id", () => {
    const options = allow(["mercadona"]);

    expect(registrable(WRITE, basket, options)).toBe(true);
    expect(registrable(WRITE, checkout, options)).toBe(true);
    expect(registrable(WRITE, event, options)).toBe(false);
  });

  it("opens exactly one tool when it is named by its qualified name", () => {
    // The reason the set takes both: adding to a basket and paying for it are
    // the same module, and one is a mistake you can undo.
    const options = allow(["mercadona_add_to_cart"]);

    expect(registrable(WRITE, basket, options)).toBe(true);
    expect(registrable(WRITE, checkout, options)).toBe(false);
  });

  it("accepts a module id and a qualified name in the same list", () => {
    const options = allow(["google-calendar", "mercadona_add_to_cart"]);

    expect(registrable(WRITE, event, options)).toBe(true);
    expect(registrable(WRITE, basket, options)).toBe(true);
    expect(registrable(WRITE, checkout, options)).toBe(false);
  });

  it("grants nothing for an empty list", () => {
    expect(registrable(WRITE, basket, allow([]))).toBe(false);
  });

  it("does not match a name by prefix", () => {
    // `mercadona` is a module; `mercadona_add` is not a tool. Neither a
    // truncated module id nor a truncated tool name may open anything.
    expect(registrable(WRITE, basket, allow(["mercado"]))).toBe(false);
    expect(registrable(WRITE, basket, allow(["mercadona_add"]))).toBe(false);
  });

  it("leaves the third-party gate untouched by the write permission", () => {
    const roster = { readOnly: true, thirdPartyData: ["names"] } as const;

    expect(registrable(roster, basket, allow(true))).toBe(false);
    expect(registrable(roster, basket, { allowThirdPartyData: true })).toBe(true);
  });
});

describe("refusal", () => {
  it("is absent exactly when the tool is registrable", () => {
    expect(refusal(WRITE, basket, allow(true))).toBeUndefined();
    expect(refusal(WRITE, basket, allow(["mercadona"]))).toBeUndefined();
  });

  it("tells a write nobody asked for apart from one that was granted elsewhere", () => {
    // The operator reading the log needs different things from each: in the
    // first they never opened writes, in the second they opened some and this
    // is not among them.
    expect(refusal(WRITE, basket, {})).toEqual({ gate: "writes", granted: "nothing" });
    expect(refusal(WRITE, checkout, allow(["mercadona_add_to_cart"]))).toEqual({
      gate: "writes",
      granted: "other",
    });
  });

  it("names the kinds of data a third-party refusal is about", () => {
    const roster = { readOnly: true, thirdPartyData: ["names", "email addresses"] } as const;

    expect(refusal(roster, basket, {})).toEqual({
      gate: "third_party_data",
      returns: ["names", "email addresses"],
    });
  });
});

describe("parseWriteGrant", () => {
  it("reads a target alone and a target with an account", () => {
    expect(parseWriteGrant("wallapop")).toEqual({ target: "wallapop" });
    expect(parseWriteGrant("wallapop:work")).toEqual({ target: "wallapop", account: "work" });
  });

  it("refuses a leading or trailing colon, a bad account name and extra colons", () => {
    for (const bad of [":work", "wallapop:", ":", "wallapop:Work", "wallapop:my-work", "a:b:c"]) {
      expect(parseWriteGrant(bad), bad).toBeUndefined();
    }
  });
});

describe("third-party consent from the panel", () => {
  const roster = { readOnly: true, thirdPartyData: ["names", "email addresses"] } as const;
  const people = { moduleId: "padel", qualifiedName: "padel_roster", toolName: "roster" } as const;
  const consent = (kinds: readonly string[], tool = "roster", moduleId = "padel"): ServeOptions => ({
    thirdPartyConsent: { [moduleId]: { [tool]: kinds } },
  });

  it("serves a tool when the consent holds every kind it declares", () => {
    expect(registrable(roster, people, consent(["names", "email addresses"]))).toBe(true);
    expect(registrable(roster, people, consent(["email addresses", "names", "phone numbers"]))).toBe(true);
  });

  it("refuses it when a declared kind is not among those agreed to", () => {
    // An adapter update that adds a kind withdraws the tool until the operator agrees again.
    expect(registrable(roster, people, consent(["names"]))).toBe(false);
    expect(registrable(roster, people, consent([]))).toBe(false);
    expect(refusal(roster, people, consent(["names"]))).toEqual({
      gate: "third_party_data",
      returns: ["names", "email addresses"],
    });
  });

  it("does not take another tool's or another module's consent for this one", () => {
    const all = ["names", "email addresses"];
    expect(registrable(roster, people, consent(all, "other_tool"))).toBe(false);
    expect(registrable(roster, people, consent(all, "roster", "tennis"))).toBe(false);
  });

  it("still lets the flag allow every tool, with or without consent", () => {
    expect(registrable(roster, people, { allowThirdPartyData: true })).toBe(true);
    expect(registrable(roster, people, { allowThirdPartyData: true, ...consent([]) })).toBe(true);
  });

  it("leaves a tool that declares nothing alone", () => {
    expect(registrable(READ, people, {})).toBe(true);
  });

  it("builds origins that carry the adapter's tool name, for tools whose names hold underscores", () => {
    const adapter = { id: "padel", tools: [{ name: "find_people", readOnly: true, thirdPartyData: ["names"] }] } as never;

    expect(servedToolNames(adapter, { thirdPartyConsent: { padel: { find_people: ["names"] } } })).toEqual(["padel_find_people"]);
    expect(servedToolNames(adapter, { thirdPartyConsent: { padel: { people: ["names"] } } })).toEqual([]);
  });

  it("reads consent under the tool name the origin carries, not one cut from the qualified name", () => {
    const search = { moduleId: "padel", qualifiedName: "padel_search_courts", toolName: "search_courts" } as const;
    expect(registrable(roster, search, consent(["names", "email addresses"], "search_courts"))).toBe(true);
    expect(registrable(roster, search, consent(["names", "email addresses"], "padel_search_courts"))).toBe(false);
    // The name carried wins even when the qualified one would slice to something else.
    const odd = { moduleId: "padel", qualifiedName: "renamed", toolName: "roster" } as const;
    expect(registrable(roster, odd, consent(["names", "email addresses"]))).toBe(true);
  });
});
