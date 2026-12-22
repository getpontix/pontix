import { describe, expect, it } from "vitest";
import {
  BLANK_PAGE,
  DESCRIPTION_HTML,
  jsonRow,
  LISTING_A,
  LISTING_B,
  LISTING_C,
  LOCATIONS_JSON,
  offerPage,
  page,
  searchPage,
  textChunk,
} from "./__fixtures__/glassdoor.js";
import { ATTRIBUTION } from "./ids.js";
import { parseLocations, parseOffer, parseSearch } from "./parse.js";

describe("parseLocations", () => {
  it("reads the cities with their region and country, skipping other types and malformed entries", () => {
    expect(parseLocations(LOCATIONS_JSON)).toEqual([
      { id: 1001, name: "Valdivia", region: "Ciudad Imaginaria", country: "ES" },
      { id: 1002, name: "Valdivia de Arriba", region: "Región Falsa", country: "ES" },
    ]);
  });

  it("falls back to locationName, and leaves region and country out when they are missing", () => {
    expect(parseLocations(JSON.stringify([{ id: 5, locationType: "C", locationName: "Lugar" }]))).toEqual([{ id: 5, name: "Lugar", region: undefined, country: undefined }]);
  });

  it("is empty for text that is not a JSON array", () => {
    expect(parseLocations("<html></html>")).toEqual([]);
    expect(parseLocations('{"id":1}')).toEqual([]);
    expect(parseLocations("")).toEqual([]);
  });
});

describe("parseSearch", () => {
  const result = parseSearch(searchPage());

  it("reads the count, how many are shown, the attribution and that only the first page is available", () => {
    expect(result.attribution).toBe(ATTRIBUTION);
    expect(result.count).toBe(13);
    expect(result.shown).toBe(3);
    expect(result.note).toMatch(/first page/i);
  });

  it("reads an offer with every field the listing holds", () => {
    expect(result.offers[0]).toEqual({
      id: LISTING_A,
      title: "Cocinero/a de partida",
      company: "Ejemplo Hostelería",
      location: "Valdivia",
      postedAgoDays: 2,
      easyApply: true,
      sponsored: false,
      salary: { period: "ANNUAL", currency: "EUR", min: 21000, median: 21600, max: 22000, source: "EMPLOYER_PROVIDED" },
      snippet: "Buscamos cocinero/a para equipo joven… Incorporación inmediata, jornada completa. Llama al [redacted].",
      url: `https://www.glassdoor.es/job-listing/cocinero-a-ejemplo-JV_IC1_KO0,10_KE11,18.htm?jl=${LISTING_A}`,
    });
  });

  it("falls back to the employer's name and leaves out what the listing does not hold", () => {
    const second = result.offers[1];
    expect(second?.id).toBe(LISTING_B);
    expect(second?.company).toBe("Bar Sin Nombre S.A.");
    expect(second?.salary).toBeUndefined();
    expect(second?.snippet).toBeUndefined();
    expect(second?.easyApply).toBe(false);
  });

  it("marks sponsored listings and never links to an address on another host", () => {
    const third = result.offers[2];
    expect(third?.id).toBe(LISTING_C);
    expect(third?.sponsored).toBe(true);
    expect(third?.url).toBe(`https://www.glassdoor.es/job-listing/x-JV.htm?jl=${LISTING_C}`);
  });

  it("tolerates missing and oddly typed members and skips entries without a usable listing id", () => {
    const html = page(
      jsonRow("0", {
        jobListings: [{ jobview: { job: { listingId: 5 } } }, { nothing: true }, { jobview: { job: { listingId: 1010000000009 } } }, "text"],
        totalJobsCount: "many",
      }),
    );
    const parsed = parseSearch(html);
    expect(parsed.count).toBeUndefined();
    expect(parsed.offers).toEqual([
      {
        id: "1010000000009",
        title: undefined,
        company: undefined,
        location: undefined,
        postedAgoDays: undefined,
        easyApply: false,
        sponsored: false,
        salary: undefined,
        snippet: undefined,
        url: "https://www.glassdoor.es/job-listing/x-JV.htm?jl=1010000000009",
      },
    ]);
  });

  it("keeps a listing whose numeric listingId is too large to be exact, taking the id from the link the header holds", () => {
    const unsafe = "10100000000000001234";
    const row = (header: string): string =>
      `0:{"jobListings":[{"jobview":{"header":{${header},"jobTitleText":"Id grande"},"job":{"listingId":${unsafe}}}}]}\n`;
    const byJobLink = parseSearch(page(row(`"jobLink":"/partner/jobListing.htm?pos=1&jobListingId=${unsafe}&jrtk=x"`)));
    expect(byJobLink.offers.map((offer) => [offer.id, offer.title])).toEqual([[unsafe, "Id grande"]]);
    const bySeoLink = parseSearch(page(row(`"seoJobLink":"https://www.glassdoor.es/job-listing/x-JV.htm?jl=${unsafe}"`)));
    expect(bySeoLink.offers.map((offer) => offer.id)).toEqual([unsafe]);
    expect(parseSearch(page(row('"jobLink":"/partner/jobListing.htm?pos=1"'))).offers).toEqual([]);
  });

  it("shows no pay when the listing gives a period with no figures, or figures with no period", () => {
    const zeros = { id: LISTING_A, payPeriod: "ANNUAL", pay: { p10: 0, p50: 0, p90: 0 } };
    const noPeriod = { id: LISTING_B, payPeriod: null, pay: { p10: 1, p50: 2, p90: 3 } };
    const parsed = parseSearch(searchPage({ listings: [zeros, noPeriod] }));
    expect(parsed.offers.map((offer) => offer.salary)).toEqual([undefined, undefined]);
  });

  it("is an empty page, not an error, when there are no listings", () => {
    expect(parseSearch(BLANK_PAGE)).toMatchObject({ count: undefined, shown: 0, offers: [] });
    expect(parseSearch(searchPage({ listings: [], count: 0 }))).toMatchObject({ count: 0, shown: 0, offers: [] });
  });
});

describe("parseOffer", () => {
  it("reads the selected job when it is the requested one", () => {
    expect(parseOffer(offerPage(LISTING_A), LISTING_A)).toEqual({
      id: LISTING_A,
      title: "Cocinero/a de partida",
      company: "Ejemplo Hostelería S.L.",
      location: "Valdivia",
      postedAgoDays: 3,
      easyApply: true,
      expired: false,
      salary: undefined,
      skills: ["Cocina", "Higiene alimentaria"],
      education: ["Formación Profesional"],
      employerRating: 3.8,
      description:
        "Cocinero/a de partida en Ciudad Imaginaria\n\nJornada completa — incorporación inmediata\n\nQUÉ HARÁS\n\n- Preparar platos de temporada & postres\n- Mantener la cocina limpia\ny ordenada\n\nSalario: 1.800 € brutos al mes. Escribe a [redacted] o llama al [redacted].",
      url: `https://www.glassdoor.es/job-listing/cocinero-a-de-partida-ejemplo-JV_IC1_KO0,20_KE21,28.htm?jl=${LISTING_A}`,
    });
  });

  it("is undefined when the page selected another listing, which is what an unknown id does", () => {
    expect(parseOffer(offerPage(LISTING_B), LISTING_A)).toBeUndefined();
    expect(parseOffer(offerPage(LISTING_B), LISTING_B)?.id).toBe(LISTING_B);
  });

  it("is undefined when the page has no selected job", () => {
    expect(parseOffer(searchPage({ selected: null }), LISTING_A)).toBeUndefined();
    expect(parseOffer(BLANK_PAGE, LISTING_A)).toBeUndefined();
  });

  it("reads the pay, the expired flag and a missing employer rating", () => {
    const html = offerPage(LISTING_A, { selected: { id: LISTING_A, expired: true, noRating: true, payPeriod: "ANNUAL", pay: { p10: 18000, p50: 19000, p90: 20000 } } });
    const offer = parseOffer(html, LISTING_A);
    expect(offer?.expired).toBe(true);
    expect(offer?.employerRating).toBeUndefined();
    expect(offer?.salary).toEqual({ period: "ANNUAL", currency: "EUR", min: 18000, median: 19000, max: 20000, source: "EMPLOYER_PROVIDED" });
  });

  it("keeps the offer without a description when the job holds none or its text row is missing", () => {
    const none = parseOffer(offerPage(LISTING_A, { selected: { id: LISTING_A, descriptionRef: null } }), LISTING_A);
    expect(none?.title).toBe("Cocinero/a de partida");
    expect(none?.description).toBeUndefined();
    const dangling = parseOffer(page(jsonRow("2a", { job: { listingId: Number(LISTING_A), jobTitle: "Solo título", jobDescription: "$99", jobListingDetails: {} } })), LISTING_A);
    expect(dangling?.title).toBe("Solo título");
    expect(dangling?.description).toBeUndefined();
  });

  it("reads a description that is inline text, and the id from the job's link when it has no listingId", () => {
    const html = page(
      jsonRow("2a", { job: { jobTitle: "Oferta", jobDescription: "<p>Texto&nbsp;inline</p>", jobLink: "/partner/jobListing.htm?x=1&jobListingId=1010000000005&y=2" } }) + textChunk("77", "unused"),
    );
    const offer = parseOffer(html, "1010000000005");
    expect(offer?.id).toBe("1010000000005");
    expect(offer?.description).toBe("Texto inline");
    expect(offer?.url).toBe("https://www.glassdoor.es/job-listing/x-JV.htm?jl=1010000000005");
  });

  it("is undefined when the selected job has neither a title nor a description", () => {
    const html = page(jsonRow("2a", { job: { listingId: Number(LISTING_A), jobDescription: "$99" } }));
    expect(parseOffer(html, LISTING_A)).toBeUndefined();
  });

  it("does not take the first listing of a search for the selected job", () => {
    expect(DESCRIPTION_HTML.length).toBeGreaterThan(0);
    expect(parseOffer(searchPage({ selected: null, listings: [{ id: LISTING_A }] }), LISTING_A)).toBeUndefined();
  });
});
