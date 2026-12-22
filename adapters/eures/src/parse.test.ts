import { describe, expect, it } from "vitest";
import { FORBIDDEN, OFFER_ANSWER, SEARCH_ANSWER } from "./__fixtures__/eures.js";
import { MAX_PAGE, PAGE_SIZE } from "./ids.js";
import { parseOffer, parseSearch } from "./parse.js";

const everyForbidden = [...FORBIDDEN.personContacts, ...FORBIDDEN.freeText];

describe("parseSearch", () => {
  const page = parseSearch(SEARCH_ANSWER, 1);

  it("reads the count, the page and whether another page follows", () => {
    expect(page.count).toBe(61);
    expect(page.page).toBe(1);
    expect(page.hasNextPage).toBe(true);
    expect(parseSearch(SEARCH_ANSWER, 3).hasNextPage).toBe(false); // 3 * 25 >= 61
    expect(parseSearch(SEARCH_ANSWER, 2).hasNextPage).toBe(true);
  });

  it("reads a vacancy with every field the answer holds", () => {
    expect(page.offers[0]).toEqual({
      id: "MTAwMDEtMTAwNDExNDIzMS1TIDE",
      title: "Produktionstechniker (m/w/d) - Spanien",
      employer: "Beispiel Maschinenbau GmbH",
      locations: ["ES61, ES"],
      postedAt: "2026-12-04",
      updatedAt: "2026-12-21",
      schedule: ["fulltime"],
      offering: "directhire",
      snippet: "Beispiel Maschinenbau GmbH baut Anlagen in Linares. Ihre Aufgaben- Wartung der Anlagen- Schulung der Produktion. Fragen an [redacted] oder unter [redacted].",
      languages: ["de"],
      url: "https://europa.eu/eures/portal/jv-se/jv-details/MTAwMDEtMTAwNDExNDIzMS1TIDE?lang=de",
    });
  });

  it("writes several regions and a country without a region as readable places", () => {
    expect(page.offers[1]?.locations).toEqual(["ES30, ES", "ES51, ES", "PT"]);
    expect(page.offers[1]?.schedule).toEqual(["flextime", "fulltime"]);
  });

  it("reads when a vacancy was last updated, the date the posted-within filter matches", () => {
    expect(page.offers[1]?.postedAt).toBe("2026-11-30");
    expect(page.offers[1]?.updatedAt).toBe("2026-12-01");
  });

  it("turns markup into plain text in the snippet and redacts contacts", () => {
    expect(page.offers[1]?.snippet).toBe("Buscamos desarrollador web con experiencia. CV a [redacted]");
  });

  it("cuts a long snippet at a word and marks the cut", () => {
    const long = parseSearch({ numberRecords: 1, jvs: [{ id: "MTAwMDEtbG9uZy0wMDAx", description: "palabra ".repeat(200) }] }, 1).offers[0]?.snippet;
    expect(long?.endsWith("…")).toBe(true);
    expect(long?.length).toBeLessThanOrEqual(301);
  });

  it("reads the translation asked for, and links the portal in that language", () => {
    const en = parseSearch(SEARCH_ANSWER, 1, { lang: "en" }).offers[1];
    expect(en?.title).toBe("Web developer");
    expect(en?.snippet).toBe("We are looking for a web developer with experience. CV to [redacted]");
    expect(en?.url).toMatch(/lang=en$/);
    expect(parseSearch(SEARCH_ANSWER, 1, { lang: "fr" }).offers[0]?.title).toBe("Produktionstechniker (m/w/d) - Spanien");
  });

  it("leaves what a vacancy does not hold undefined or empty and never throws on a bare one", () => {
    expect(page.offers[2]).toEqual({
      id: "MTAwMDEtQkFSRS1JRC0wMDAxLVM",
      title: undefined,
      employer: undefined,
      locations: [],
      postedAt: undefined,
      updatedAt: undefined,
      schedule: [],
      offering: undefined,
      snippet: undefined,
      languages: [],
      url: "https://europa.eu/eures/portal/jv-se/jv-details/MTAwMDEtQkFSRS1JRC0wMDAxLVM?lang=en",
    });
  });

  it("survives partial or foreign JSON", () => {
    for (const json of [null, undefined, 3, "x", [], {}, { jvs: null }, { jvs: [null, 4, {}, { id: 7 }] }, { numberRecords: "many", jvs: [] }]) {
      const result = parseSearch(json, 1);
      expect(result.offers).toEqual([]);
      expect(result.hasNextPage).toBe(false);
    }
    expect(parseSearch({}, 1).count).toBeUndefined();
  });

  it("without a count, a full page means there may be another", () => {
    const jvs = Array.from({ length: PAGE_SIZE }, (_, i) => ({ id: `MTAwMDEt-${String(i).padStart(4, "0")}` }));
    expect(parseSearch({ jvs }, 1).hasNextPage).toBe(true);
    expect(parseSearch({ jvs: jvs.slice(1) }, 1).hasNextPage).toBe(false);
  });

  it("stops at the deepest page the connector asks for, whatever the count says", () => {
    expect(parseSearch({ numberRecords: 5000, jvs: [] }, MAX_PAGE - 1).hasNextPage).toBe(true);
    expect(parseSearch({ numberRecords: 5000, jvs: [] }, MAX_PAGE).hasNextPage).toBe(false);
    expect(parseSearch({ numberRecords: 5000, jvs: [] }, MAX_PAGE + 1).hasNextPage).toBe(false);
  });

  it("decodes and redacts a title like any other advertiser text", () => {
    const answer = { numberRecords: 1, jvs: [{ id: "MTAwMDEtdGl0bGU", title: "<b>Dev</b> &amp; Ops &eacute; jobs@example.org 030 7654321" }] };
    expect(parseSearch(answer, 1).offers[0]?.title).toBe("Dev & Ops é [redacted] [redacted]");
    const translated = { jvs: [{ id: "MTAwMDEtdGl0bGU", title: "x", availableLanguages: ["en"], translations: { en: { title: "<i>Dev</i> bewerbung@example.org" } } }] };
    expect(parseSearch(translated, 1, { lang: "en" }).offers[0]?.title).toBe("Dev [redacted]");
  });

  it("never lets a contact detail through", () => {
    const leaky = { jvs: [{ id: "MTAwMDEtbGVhaw", title: "Job jobs@example.org 030 7654321" }] };
    expect(JSON.stringify(parseSearch(leaky, 1))).not.toMatch(/jobs@example|7654321/);
    const text = JSON.stringify(parseSearch(SEARCH_ANSWER, 1, { lang: "en" })) + JSON.stringify(page);
    for (const secret of everyForbidden) expect(text, secret).not.toContain(secret);
  });
});

describe("parseOffer", () => {
  const offer = parseOffer(OFFER_ANSWER);

  it("reads the vacancy in its own language by default", () => {
    expect(offer).toEqual({
      id: "MTAwMDEtMTAwNDExNDIzMS1TIDE",
      reference: "10001-1004114231-S",
      language: "de",
      availableLanguages: ["de", "en"],
      title: "Produktionstechniker (m/w/d) - Spanien",
      description:
        "Beispiel Maschinenbau GmbH baut Anlagen in Linares. Wartung der Anlagen Schulung der Produktion Fragen an [redacted] oder unter [redacted].",
      employer: { name: "Beispiel Maschinenbau GmbH", website: "https://www.example.com", sectors: ["c26.3.0"], size: "medium-sizedenterprise" },
      locations: ["Linares, ES61, ES", "ES"],
      schedule: ["fulltime"],
      offering: "directhire",
      positions: 2,
      period: { start: "2026-12-04", end: "2027-10-01", description: "Das Stellenangebot ist unbefristet", immediateStart: true },
      experience: [{ value: 5, unit: "year", description: undefined }],
      skills: ["http://data.europa.eu/esco/skill/00000000-0000-0000-0000-0000000000aa"],
      languages: [{ code: "en", level: "b1" }],
      workingLanguages: ["de", "en"],
      applicationInstructions: [
        "Gewünschte Bewerbungsarten: per E-Mail, über Internet Internetadresse: https://jobs.example.com/en/jobs/286 Anruf unter [redacted] oder [redacted] Details: 10001-1004114231-S (https://www.example.org/jobsuche/jobdetail/10001-1004114231-S)",
      ],
      createdAt: "2026-12-04",
      updatedAt: "2026-12-21",
      url: "https://europa.eu/eures/portal/jv-se/jv-details/MTAwMDEtMTAwNDExNDIzMS1TIDE?lang=de",
    });
  });

  it("picks the profile for the language asked for, then the preferred one, then the first", () => {
    expect(parseOffer(OFFER_ANSWER, "en")?.title).toBe("Production technician (m/f/d) - Spain");
    expect(parseOffer(OFFER_ANSWER, "en")?.url).toMatch(/lang=en$/);
    expect(parseOffer(OFFER_ANSWER, "fr")?.language).toBe("de");
    const noPreferred = { ...OFFER_ANSWER, preferredLanguage: undefined, jvProfiles: { en: OFFER_ANSWER.jvProfiles.en } };
    expect(parseOffer(noPreferred, "fr")?.language).toBe("en");
  });

  it("leaves a thin profile's missing parts undefined or empty", () => {
    const thin = parseOffer(OFFER_ANSWER, "en");
    expect(thin?.reference).toBe("10001-1004114231-S");
    expect(thin?.period).toEqual({ start: undefined, end: undefined, description: undefined, immediateStart: undefined });
    expect(thin?.experience).toEqual([]);
    expect(thin?.skills).toEqual([]);
    expect(thin?.languages).toEqual([]);
    expect(thin?.employer.size).toBeUndefined();
  });

  it("returns nothing for an answer that holds no vacancy, and never throws", () => {
    for (const json of [null, undefined, 3, "x", [], {}, { id: "abc" }, { id: "abc", jvProfiles: {} }, { jvProfiles: { en: {} } }, { id: "abc", jvProfiles: { en: null } }]) {
      expect(parseOffer(json), JSON.stringify(json)).toBeUndefined();
    }
    expect(parseOffer({ id: "MTAwMDEtZW1wdHk", jvProfiles: { en: {} } })?.title).toBeUndefined();
  });

  it("ignores malformed members instead of failing", () => {
    const messy = {
      id: "MTAwMDEtbWVzc3k",
      creationDate: "yesterday",
      jvProfiles: { en: { title: 4, locations: "x", requiredExperiences: [null, { measure: "5" }], positionLanguages: [{}, null], requiredSkills: [1, "uri"], employmentPeriod: 3, employer: [] } },
    };
    const result = parseOffer(messy);
    expect(result?.title).toBeUndefined();
    expect(result?.locations).toEqual([]);
    expect(result?.skills).toEqual(["uri"]);
    expect(result?.createdAt).toBeUndefined();
  });

  it("writes a place once when the city repeats the region code", () => {
    const answer = { ...OFFER_ANSWER, jvProfiles: { de: { locations: [{ countryCode: "es", region: "es511", cityName: "ES511" }] } } };
    expect(parseOffer(answer)?.locations).toEqual(["ES511, ES"]);
  });

  it("decodes and redacts a title, and decodes text once", () => {
    const answer = { id: "MTAwMDEtdGl0bGU", jvProfiles: { en: { title: "<b>Dev</b> &amp; Ops jobs@example.org +49 30 1234567", description: '<a href="https://example.org/x">&lt;b&gt;bold&lt;/b&gt;</a>' } } };
    const result = parseOffer(answer);
    expect(result?.title).toBe("Dev & Ops [redacted] [redacted]");
    expect(result?.description).toBe("<b>bold</b> (https://example.org/x)");
    expect(JSON.stringify(result)).not.toMatch(/jobs@example|1234567/);
  });

  it("never lets a person's contact details or an advertiser's free-text contacts through, in any language", () => {
    for (const lang of [undefined, "de", "en"]) {
      const text = JSON.stringify(parseOffer(OFFER_ANSWER, lang));
      expect(text).not.toMatch(/personContacts|givenName|familyName|communications/);
      for (const secret of everyForbidden) expect(text, `${lang ?? "default"}: ${secret}`).not.toContain(secret);
    }
  });
});
