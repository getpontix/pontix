import { PontixError } from "@pontix/core/adapter";
import { describe, expect, it } from "vitest";
import { parseListingId } from "./ids.js";

describe("parseListingId", () => {
  it("accepts the listing id as digits, with surrounding spaces", () => {
    expect(parseListingId("1000000012345")).toBe("1000000012345");
    expect(parseListingId("  1000000012345 ")).toBe("1000000012345");
  });

  it("reads jl= and jobListingId= from a Glassdoor link on any Glassdoor host", () => {
    expect(parseListingId("https://www.glassdoor.es/job-listing/x-JV_IC1_KO0,1.htm?jl=1000000012345")).toBe("1000000012345");
    expect(parseListingId("https://www.glassdoor.com/partner/jobListing.htm?pos=1&jobListingId=1000000012345&src=x")).toBe("1000000012345");
    expect(parseListingId("https://glassdoor.co.uk/Empleo/a-empleos-SRCH_KO0,1.htm?fromAge=3&jl=1000000012345")).toBe("1000000012345");
  });

  it.each([
    ["", "empty"],
    ["12345", "too short"],
    ["123456789012345678901", "too long"],
    ["10103600078x9", "letters"],
    ["http://www.glassdoor.es/job-listing/x.htm?jl=1000000012345", "not https"],
    ["https://www.example.com/job-listing/x.htm?jl=1000000012345", "another host"],
    ["https://notglassdoor.com/x.htm?jl=1000000012345", "a host that only ends like Glassdoor"],
    ["https://www.glassdoor.attacker.com/x.htm?jl=1000000012345", "a Glassdoor label under someone else's domain"],
    ["https://glassdoor.evil.es/x.htm?jl=1000000012345", "a domain that only starts like Glassdoor"],
    ["https://www.glassdoor.es/job-listing/x.htm", "no id in the link"],
    ["https://www.glassdoor.es/job-listing/x.htm?jl=abc", "a non-numeric id in the link"],
  ])("refuses %j (%s) with invalid_input", (value) => {
    expect(() => parseListingId(value)).toThrow(PontixError);
    expect(() => parseListingId(value)).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });
});
