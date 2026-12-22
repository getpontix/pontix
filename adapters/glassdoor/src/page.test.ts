import { describe, expect, it } from "vitest";
import { BLANK_PAGE, JUST_A_MOMENT_PAGE, LISTING_A, offerPage, page, SECURITY_PAGE, searchPage, jsonRow, textChunk } from "./__fixtures__/glassdoor.js";
import { pageKind } from "./page.js";

describe("pageKind", () => {
  it("is results for a search page and for a page that carries an offer's detail", () => {
    expect(pageKind(searchPage())).toBe("results");
    expect(pageKind(offerPage(LISTING_A))).toBe("results");
  });

  it("is challenge for the security page the site answers a listing request with and for Cloudflare's interstitial", () => {
    expect(pageKind(SECURITY_PAGE)).toBe("challenge");
    expect(pageKind(JUST_A_MOMENT_PAGE)).toBe("challenge");
  });

  it("is not fooled by a challenge script on a page that holds data, nor by offer text that names a check", () => {
    const withScript = searchPage().replace("</body>", '<script src="/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1?ray=0"></script></body>');
    expect(pageKind(withScript)).toBe("results");
    const mentioning = offerPage(LISTING_A, { description: "<p>Security | Glassdoor <title>Just a moment...</title> cferror_details</p>" });
    expect(pageKind(mentioning)).toBe("results");
  });

  it("does not take the bare challenge-platform script of an ordinary page for a challenge", () => {
    const ordinary = BLANK_PAGE.replace("</body>", '<script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></body>');
    expect(pageKind(ordinary)).toBe("unknown");
  });

  it("is unknown for anything else, a page with a flight but no listings included", () => {
    expect(pageKind(BLANK_PAGE)).toBe("unknown");
    expect(pageKind("")).toBe("unknown");
    expect(pageKind(page(jsonRow("1", { other: true }) + textChunk("2", "x")))).toBe("unknown");
  });
});
