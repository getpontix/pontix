import { describe, expect, it } from "vitest";
import { MODULE_ID, parseThirdPartyConsent } from "./third-party-consent.js";

describe("parseThirdPartyConsent", () => {
  it("keeps well-formed consent as it is", () => {
    const consent = { padel: { roster: ["names"], lookup: ["email addresses", "names"] }, "google-calendar": { list: [] } };
    expect(parseThirdPartyConsent(consent)).toEqual(consent);
  });

  it("reads anything that is not an object as no consent", () => {
    for (const odd of [undefined, null, "yes", 5, true, ["padel"]]) {
      expect(parseThirdPartyConsent(odd), String(odd)).toEqual({});
    }
  });

  it("drops a module whose value is not an object of tools", () => {
    expect(parseThirdPartyConsent({ padel: "everything" })).toEqual({});
    expect(parseThirdPartyConsent({ padel: ["roster"] })).toEqual({});
    expect(parseThirdPartyConsent({ padel: null })).toEqual({});
  });

  it("leaves out a tool whose list is not all strings, whole rather than trimmed", () => {
    expect(parseThirdPartyConsent({ padel: { roster: "names" } })).toEqual({});
    expect(
      parseThirdPartyConsent({
        padel: { roster: ["names", 7], lookup: ["names"], bad: null },
        tennis: { x: "all" },
      }),
    ).toEqual({ padel: { lookup: ["names"] } });
  });

  it("rejects module ids that are not plain ids", () => {
    const tools = { roster: ["names"] };
    for (const bad of ["", "Padel", "1padel", "pa del", "pa/del", "../x", "a".repeat(41), "-padel", "padel;rm"]) {
      expect(MODULE_ID.test(bad), bad).toBe(false);
      expect(parseThirdPartyConsent({ [bad]: tools }), bad).toEqual({});
    }
    expect(parseThirdPartyConsent({ padel: tools, "Bad Id": tools })).toEqual({ padel: tools });
    expect(parseThirdPartyConsent({ [`a${"b".repeat(39)}`]: tools })).toEqual({ [`a${"b".repeat(39)}`]: tools });
  });
});
