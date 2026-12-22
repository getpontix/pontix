import { describe, expect, it } from "vitest";
import { BOT_DETECTION_PAGE, CHALLENGE_PAGE, offerPage, OTHER_PAGE, resultsPage, SIGNIN_PAGE } from "./__fixtures__/indeed.js";
import { pageKind } from "./page.js";

describe("pageKind", () => {
  it("knows a results page, even though it carries Cloudflare's challenge-platform script", () => {
    expect(resultsPage()).toContain("challenge-platform");
    expect(pageKind(resultsPage())).toBe("results");
    expect(pageKind(resultsPage({ results: [] }))).toBe("results");
  });

  it("knows an offer page", () => {
    expect(pageKind(offerPage())).toBe("results");
  });

  it("knows Cloudflare's interstitial", () => {
    expect(pageKind(CHALLENGE_PAGE)).toBe("challenge");
    expect(pageKind('<html><head><title>Attention Required! | Cloudflare</title></head><body><div id="challenge-form"></div></body></html>')).toBe("challenge");
    expect(pageKind("<html><body>cf-browser-verification</body></html>")).toBe("challenge");
  });

  it("knows Indeed's anonymous bot detection and the sign-in wall as sign-in pages", () => {
    expect(pageKind(BOT_DETECTION_PAGE)).toBe("signin");
    expect(pageKind(SIGNIN_PAGE)).toBe("signin");
  });

  it("does not take data for a challenge when the offer text mentions one", () => {
    const page = resultsPage({ results: [{ jobkey: "0123456789abcdef", displayTitle: "<title>Just a moment...</title> challenge-form" }] });
    expect(pageKind(page)).toBe("results");
  });

  it("calls anything else unknown, empty text included", () => {
    expect(pageKind(OTHER_PAGE)).toBe("unknown");
    expect(pageKind("")).toBe("unknown");
  });
});
