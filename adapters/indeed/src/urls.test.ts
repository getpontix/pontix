import { PontixError } from "@pontix/core/adapter";
import { describe, expect, it } from "vitest";
import { KEY_A } from "./__fixtures__/indeed.js";
import { offerPath, parseJobkey, POSTED_WITHIN_DAYS, searchPath, webUrl } from "./urls.js";

describe("searchPath", () => {
  it("builds the search with the keyword and the place encoded", () => {
    expect(searchPath({ keyword: " react developer ", location: "A Coruña" })).toBe("/jobs?q=react%20developer&l=A%20Coru%C3%B1a");
  });

  it("accepts a keyword alone or a place alone", () => {
    expect(searchPath({ keyword: "cocinero" })).toBe("/jobs?q=cocinero");
    expect(searchPath({ location: "Sevilla" })).toBe("/jobs?l=Sevilla");
  });

  it("maps how recently an offer was posted to the days the site filters by", () => {
    expect(POSTED_WITHIN_DAYS).toEqual({ day: 1, "3days": 3, week: 7, "2weeks": 14 });
    expect(searchPath({ keyword: "x", postedWithin: "day" })).toBe("/jobs?q=x&fromage=1");
    expect(searchPath({ keyword: "x", postedWithin: "3days" })).toBe("/jobs?q=x&fromage=3");
    expect(searchPath({ keyword: "x", postedWithin: "week" })).toBe("/jobs?q=x&fromage=7");
    expect(searchPath({ keyword: "x", postedWithin: "2weeks" })).toBe("/jobs?q=x&fromage=14");
  });

  it("refuses a search with neither a keyword nor a place, as invalid_input", () => {
    for (const query of [{}, { keyword: "  ", location: "" }]) {
      expect(() => searchPath(query)).toThrow(PontixError);
      expect(() => searchPath(query)).toThrow(/keyword or a location/);
    }
  });

  it("refuses an unknown posted-within value and an absurdly long text", () => {
    expect(() => searchPath({ keyword: "x", postedWithin: "year" as never })).toThrow(/postedWithin/);
    expect(() => searchPath({ keyword: "x", postedWithin: "toString" as never })).toThrow(/postedWithin/);
    expect(() => searchPath({ keyword: "x".repeat(201) })).toThrow(/too long/);
  });

  it("carries the invalid_input kind", () => {
    expect(() => searchPath({})).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });
});

describe("offerPath", () => {
  it("opens the offer through a search with a place, because a bare vjk returns no data", () => {
    expect(offerPath(KEY_A)).toBe(`/jobs?l=Espa%C3%B1a&vjk=${KEY_A}`);
  });

  it("refuses anything but a job key, so no text can add query parameters", () => {
    for (const bad of ["abc", `${KEY_A}&start=10`, `${KEY_A}#x`, ""]) {
      expect(() => offerPath(bad), bad).toThrow(expect.objectContaining({ code: "invalid_input" }));
    }
  });
});

describe("parseJobkey", () => {
  it("accepts a 16-character hex key, any case, trimmed, and returns it lowercase", () => {
    expect(parseJobkey(` ${KEY_A.toUpperCase()} `)).toBe(KEY_A);
  });

  it("takes the key out of an Indeed link with jk or vjk", () => {
    expect(parseJobkey(`https://es.indeed.com/viewjob?jk=${KEY_A}&from=serp`)).toBe(KEY_A);
    expect(parseJobkey(`https://es.indeed.com/jobs?q=react&l=Madrid&vjk=${KEY_A}`)).toBe(KEY_A);
    expect(parseJobkey(`https://www.indeed.com/viewjob?jk=${KEY_A}`)).toBe(KEY_A);
  });

  it("rejects anything else before any request", () => {
    for (const value of [
      "",
      "abc",
      "0123456789abcde",
      "0123456789abcdeg",
      "0123456789abcdef0",
      "../../etc/passwd",
      `https://evil.example.com/viewjob?jk=${KEY_A}`,
      `https://indeed.com.evil.example/viewjob?jk=${KEY_A}`,
      "https://es.indeed.com/viewjob?jk=short",
      "https://es.indeed.com/jobs?q=react",
      `javascript:alert(1)//?jk=${KEY_A}`,
    ]) {
      expect(() => parseJobkey(value), value).toThrow(PontixError);
    }
  });
});

describe("webUrl", () => {
  it("is the public offer link, for a person to open", () => {
    expect(webUrl(KEY_A)).toBe(`https://es.indeed.com/viewjob?jk=${KEY_A}`);
  });

  it("encodes a key it did not validate, so page data cannot add query parameters", () => {
    expect(webUrl("a&b#c")).toBe("https://es.indeed.com/viewjob?jk=a%26b%23c");
  });
});
