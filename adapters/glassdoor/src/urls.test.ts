import { PontixError } from "@pontix/core/adapter";
import { describe, expect, it } from "vitest";
import { locationLookupPath, offerPath, POSTED_WITHIN_DAYS, searchPath, slugify, webUrl } from "./urls.js";

const kindOf = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    return error instanceof PontixError ? error.code : "other";
  }
  return undefined;
};

describe("locationLookupPath", () => {
  it("asks the city autocomplete with the term encoded", () => {
    expect(locationLookupPath("Madrid")).toBe("/autocomplete/location?locationTypeFilters=CITY&caller=jobs&term=Madrid");
    expect(locationLookupPath(" Sant Cugat & más ")).toBe("/autocomplete/location?locationTypeFilters=CITY&caller=jobs&term=Sant%20Cugat%20%26%20m%C3%A1s");
  });

  it("refuses an empty term and one over 100 characters", () => {
    expect(kindOf(() => locationLookupPath("   "))).toBe("invalid_input");
    expect(kindOf(() => locationLookupPath("a".repeat(101)))).toBe("invalid_input");
    expect(kindOf(() => locationLookupPath("a".repeat(100)))).toBeUndefined();
  });
});

describe("slugify", () => {
  it("lowercases, joins words with hyphens and keeps accents", () => {
    expect(slugify("  Diseñador   UX  ")).toBe("diseñador-ux");
  });

  it("turns punctuation into word breaks and never leaves a path, query or offset character", () => {
    expect(slugify("node.js / react?")).toBe("node-js-react");
    expect(slugify("a_b#c%d")).toBe("a-b-c-d");
    expect(slugify("--x--")).toBe("x");
  });

  it("is empty when nothing letter or digit is left", () => {
    expect(slugify("+++ ///")).toBe("");
  });
});

describe("searchPath", () => {
  it("builds the keyword-only path with the KO offsets counted on the unencoded slug", () => {
    expect(searchPath({ keyword: "react" })).toBe("/Empleo/react-empleos-SRCH_KO0,5.htm");
    expect(searchPath({ keyword: "Diseñador" })).toBe("/Empleo/dise%C3%B1ador-empleos-SRCH_KO0,9.htm");
    expect(searchPath({ keyword: "React  Native" })).toBe("/Empleo/react-native-empleos-SRCH_KO0,12.htm");
  });

  it("builds the city and keyword path with the IL, IC and KO parts", () => {
    expect(searchPath({ keyword: "react", city: { id: 2664239, name: "Madrid" } })).toBe(
      "/Empleo/madrid-react-empleos-SRCH_IL.0,6_IC2664239_KO7,12.htm",
    );
    expect(searchPath({ keyword: "java developer", city: { id: 2664431, name: "Boadilla del Monte" } })).toBe(
      "/Empleo/boadilla-del-monte-java-developer-empleos-SRCH_IL.0,18_IC2664431_KO19,33.htm",
    );
  });

  it("builds the city-only path the site links to, with no KO part", () => {
    expect(searchPath({ city: { id: 2649917, name: "Valladolid" } })).toBe("/Empleo/valladolid-empleos-SRCH_IL.0,10_IC2649917.htm");
  });

  it("encodes accents in the city slug but counts them once", () => {
    expect(searchPath({ keyword: "chef", city: { id: 7, name: "Málaga" } })).toBe("/Empleo/m%C3%A1laga-chef-empleos-SRCH_IL.0,6_IC7_KO7,11.htm");
  });

  it("maps postedWithin to fromAge", () => {
    expect(POSTED_WITHIN_DAYS).toEqual({ day: 1, "3days": 3, week: 7, "2weeks": 14 });
    expect(searchPath({ keyword: "react", postedWithin: "week" })).toBe("/Empleo/react-empleos-SRCH_KO0,5.htm?fromAge=7");
  });

  it("adds the selected job as jl, after fromAge when both are given", () => {
    expect(searchPath({ keyword: "react", jobId: "1000000012345" })).toBe("/Empleo/react-empleos-SRCH_KO0,5.htm?jl=1000000012345");
    expect(searchPath({ keyword: "react", postedWithin: "3days", jobId: "1000000012345" })).toBe(
      "/Empleo/react-empleos-SRCH_KO0,5.htm?fromAge=3&jl=1000000012345",
    );
  });

  it("refuses a search without keyword or city, text over 200 characters, an unknown postedWithin and a bad city", () => {
    expect(kindOf(() => searchPath({}))).toBe("invalid_input");
    expect(kindOf(() => searchPath({ keyword: "   " }))).toBe("invalid_input");
    expect(kindOf(() => searchPath({ keyword: "a".repeat(201) }))).toBe("invalid_input");
    expect(kindOf(() => searchPath({ keyword: "a".repeat(200) }))).toBeUndefined();
    expect(kindOf(() => searchPath({ keyword: "react", postedWithin: "year" as never }))).toBe("invalid_input");
    expect(kindOf(() => searchPath({ keyword: "react", postedWithin: "toString" as never }))).toBe("invalid_input");
    expect(kindOf(() => searchPath({ keyword: "react", city: { id: 0, name: "Madrid" } }))).toBe("invalid_input");
    expect(kindOf(() => searchPath({ keyword: "react", city: { id: 1.5, name: "Madrid" } }))).toBe("invalid_input");
    expect(kindOf(() => searchPath({ keyword: "react", city: { id: 1, name: "+++" } }))).toBe("invalid_input");
  });

  it("refuses a keyword with no letter or digit, and a malformed job id", () => {
    expect(kindOf(() => searchPath({ keyword: "+++" }))).toBe("invalid_input");
    expect(kindOf(() => searchPath({ keyword: "react", jobId: "12x" }))).toBe("invalid_input");
  });
});

describe("offerPath", () => {
  it("is a neutral keyword search that selects the listing with jl", () => {
    expect(offerPath("1000000012345")).toBe("/Empleo/empleo-empleos-SRCH_KO0,6.htm?jl=1000000012345");
  });

  it("refuses an id that is not 8 to 20 digits", () => {
    expect(kindOf(() => offerPath("12"))).toBe("invalid_input");
    expect(kindOf(() => offerPath("1000000012345&x=1"))).toBe("invalid_input");
  });
});

describe("webUrl", () => {
  it("is a public Glassdoor link a person can open", () => {
    expect(webUrl("1000000012345")).toBe("https://www.glassdoor.es/job-listing/x-JV.htm?jl=1000000012345");
  });
});
