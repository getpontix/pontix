import { describe, expect, it } from "vitest";
import { STRINGS } from "./i18n.js";
import {
  buildRequest,
  checkDraft,
  curlExample,
  emptyDraft,
  expiryDate,
  reachWords,
  summaryWords,
  toggled,
  type Draft,
  type FormModule,
} from "./tokens-model.js";

const MODULES: FormModule[] = [
  {
    id: "wallapop",
    name: "Wallapop",
    kind: "connector",
    tools: [{ name: "search_listings", write: false }, { name: "add_favorite", write: true }],
    accounts: [{ name: "casa", primary: true }, { name: "work", primary: false }],
  },
  { id: "docs", name: "docs", kind: "mcp-server", tools: [{ name: "search" }], accounts: [] },
];
const NOW = Date.UTC(2026, 11, 16);
const draft = (over: Partial<Draft>): Draft => ({ ...emptyDraft(), name: "home", ...over });

describe("a new form", () => {
  it("has nothing chosen, no writes and a 90 day expiry", () => {
    expect(emptyDraft()).toEqual({ name: "", reach: "", modules: {}, writes: false, expiry: "90" });
  });
});

describe("what the form refuses before sending", () => {
  it("wants a name, then a reach, then at least one module when it is limited", () => {
    expect(checkDraft(draft({ name: "  " }), MODULES)).toBe("errName");
    expect(checkDraft(draft({ name: "x".repeat(81) }), MODULES)).toBe("errName");
    expect(checkDraft(draft({}), MODULES)).toBe("errReach");
    expect(checkDraft(draft({ reach: "chosen" }), MODULES)).toBe("errModules");
    // A choice of a module that is no longer offered is not a choice.
    expect(checkDraft(draft({ reach: "chosen", modules: { gone: { tools: [], accounts: [] } } }), MODULES)).toBe("errModules");
    expect(checkDraft(draft({ reach: "chosen", modules: { docs: { tools: [], accounts: [] } } }), MODULES)).toBeNull();
    expect(checkDraft(draft({ reach: "all" }), MODULES)).toBeNull();
  });
});

describe("the request", () => {
  it("says everything as '*', and 'never' as null", () => {
    expect(buildRequest(draft({ reach: "all", expiry: "never" }), MODULES)).toEqual({ name: "home", scope: { modules: "*", writes: false }, expiresInDays: null });
  });

  it("sends limits only where something was ticked, and the days as a number", () => {
    const request = buildRequest(
      draft({ reach: "chosen", writes: true, expiry: "30", modules: { wallapop: { tools: ["search_listings"], accounts: ["@primary", "work"] }, docs: { tools: [], accounts: [] }, gone: { tools: ["x"], accounts: [] } } }),
      MODULES,
    );
    expect(request).toEqual({
      name: "home",
      scope: { modules: { wallapop: { tools: ["search_listings"], accounts: ["@primary", "work"] }, docs: {} }, writes: true },
      expiresInDays: 30,
    });
  });

  it("trims the name", () => {
    expect(buildRequest(draft({ name: "  home  ", reach: "all" }), MODULES).name).toBe("home");
  });
});

describe("a scope in words", () => {
  const t = STRINGS.en.tokens;
  it("names what it reaches, with the main account by its name", () => {
    expect(reachWords({ modules: "*" }, t, MODULES)).toBe("Everything");
    expect(reachWords({ modules: { wallapop: { tools: ["search_listings"], accounts: ["@primary"] }, docs: {} } }, t, MODULES)).toBe(
      "Wallapop, only search_listings, only on casa; docs",
    );
    expect(reachWords({ modules: { wallapop: { accounts: ["work"] } } }, t, MODULES)).toBe("Wallapop, only on work");
  });

  it("keeps the id of a module that is not offered any more", () => {
    expect(reachWords({ modules: { vanished: {} } }, t, MODULES)).toBe("vanished");
  });

  it("says in both languages what the form will make, before it is made", () => {
    for (const locale of ["en", "es"] as const) {
      const words = summaryWords(draft({ reach: "chosen", writes: false, expiry: "90", modules: { docs: { tools: [], accounts: [] } } }), MODULES, STRINGS[locale].tokens, locale, NOW);
      expect(words).toHaveLength(3);
      expect(words[0]).toContain("docs");
      expect(words[1]).toBe(STRINGS[locale].tokens.summaryReadOnly);
      expect(words[2]).toContain("2027");
    }
    const all = summaryWords(draft({ reach: "all", writes: true, expiry: "never" }), MODULES, t, "en", NOW);
    expect(all).toEqual([t.summaryAll, t.summaryWrites, t.summaryNever]);
    expect(summaryWords(draft({}), MODULES, t, "en", NOW)[0]).toBe(t.summaryNoReach);
    expect(summaryWords(draft({ reach: "chosen" }), MODULES, t, "en", NOW)[0]).toBe(t.summaryNoModules);
  });
});

describe("small helpers", () => {
  it("dates an expiry from now, or not at all", () => {
    expect(expiryDate("30", NOW)?.toISOString()).toBe("2027-01-15T00:00:00.000Z");
    expect(expiryDate("never", NOW)).toBeUndefined();
  });

  it("writes the example with a variable, not a secret", () => {
    expect(curlExample("https://x.example/api/v1")).toBe('curl -H "Authorization: Bearer $PONTIX_API_TOKEN" https://x.example/api/v1/tools');
  });

  it("flips a value in a list and keeps the order", () => {
    expect(toggled(["a", "b"], "c")).toEqual(["a", "b", "c"]);
    expect(toggled(["a", "b", "c"], "b")).toEqual(["a", "c"]);
  });
});
