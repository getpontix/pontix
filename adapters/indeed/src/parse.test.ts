import { describe, expect, it } from "vitest";
import { CARDS, FORBIDDEN, KEY_A, KEY_B, KEY_C, OFFER_BODY, offerPage, resultsPage } from "./__fixtures__/indeed.js";
import { ATTRIBUTION } from "./ids.js";
import { parseOffer, parseSearch } from "./parse.js";

describe("parseSearch", () => {
  const page = parseSearch(resultsPage());

  it("reads the count, how many are shown, the attribution and that only the first page is available", () => {
    expect(page.attribution).toBe(ATTRIBUTION);
    expect(page.count).toBe(2043);
    expect(page.shown).toBe(2);
    expect(page.note).toMatch(/first page/i);
  });

  it("reads an offer with every field the card holds", () => {
    expect(page.offers[0]).toEqual({
      id: KEY_A,
      title: 'Desarrollador/a React {Senior} "remoto"',
      company: "Ejemplo Software S.L.",
      location: "Valdivia, Ciudad Imaginaria",
      remote: true,
      postedAt: "2026-11-24",
      postedAgo: "Recién publicado",
      jobTypes: ["Jornada completa", "Indefinido"],
      salary: "De 30.000 € a 40.000 € al año",
      snippet: "Trabajar con React & TypeScript en el equipo de producto. Escribe a [redacted] o llama al [redacted].",
      sponsored: false,
      url: `https://es.indeed.com/viewjob?jk=${KEY_A}`,
    });
  });

  it("leaves out what the card does not hold and marks sponsored ones", () => {
    const second = page.offers[1];
    expect(second?.id).toBe(KEY_B);
    expect(second?.salary).toBeUndefined();
    expect(second?.jobTypes).toEqual([]);
    expect(second?.remote).toBe(false);
    expect(second?.sponsored).toBe(true);
  });

  it("cuts a long snippet at a word and marks the cut", () => {
    const snippet = page.offers[1]?.snippet;
    expect(snippet?.endsWith("…")).toBe(true);
    expect(snippet?.length).toBeLessThanOrEqual(301);
    expect(snippet).not.toMatch(/\s…$/);
  });

  it("keeps no markup, entity or contact in any output", () => {
    const text = JSON.stringify(page);
    for (const forbidden of FORBIDDEN) expect(text, forbidden).not.toContain(forbidden);
  });

  it("falls back to the plain title and to the creation date", () => {
    const [offer] = parseSearch(resultsPage({ results: [{ jobkey: KEY_C, title: "Peón", company: "Muestra", createDate: 1795400000000 }] })).offers;
    expect(offer?.title).toBe("Peón");
    expect(offer?.postedAt).toBe("2026-11-23");
  });

  it("skips a card with no usable job key and counts only what it shows", () => {
    const parsed = parseSearch(resultsPage({ results: [{ displayTitle: "No key" }, { jobkey: "short", displayTitle: "Bad key" }, ...CARDS] }));
    expect(parsed.offers.map((offer) => offer.id)).toEqual([KEY_A, KEY_B]);
    expect(parsed.shown).toBe(2);
  });

  it("works when the blobs end without a semicolon", () => {
    expect(parseSearch(resultsPage({ bare: true })).offers).toHaveLength(2);
  });

  it("reads an empty results page as no offers, with the count the page gives", () => {
    expect(parseSearch(resultsPage({ results: [], total: 0 }))).toMatchObject({ count: 0, shown: 0, offers: [] });
  });

  it("never throws on malformed input", () => {
    for (const html of ["", "<html></html>", "window._initialData={", 'window.mosaic.providerData["mosaic-provider-jobcards"]={"metaData":1}', "\u0000\ufffd"]) {
      expect(() => parseSearch(html), html).not.toThrow();
      expect(parseSearch(html).offers).toEqual([]);
    }
    const odd = resultsPage({ results: [null, 3, "x", [], { jobkey: KEY_A, displayTitle: 7, company: {}, pubDate: "soon", jobTypes: "full", salarySnippet: 4, snippet: 9, remoteLocation: "yes" }] });
    const [offer] = parseSearch(odd).offers;
    expect(offer).toMatchObject({ id: KEY_A, title: undefined, company: undefined, postedAt: undefined, jobTypes: [], salary: undefined, snippet: undefined, remote: false });
    expect(parseSearch(resultsPage({ total: Number.NaN })).count).toBeUndefined();
  });
});

describe("parseOffer", () => {
  const offer = parseOffer(offerPage(), KEY_A);

  it("reads the offer the page opened", () => {
    expect(offer).toEqual({
      id: KEY_A,
      title: "Desarrollador/a React",
      company: "Ejemplo Software S.L.",
      location: "Valdivia, Ciudad Imaginaria",
      jobType: "Jornada completa",
      salary: "De 30.000 € a 40.000 € al año",
      benefits: ["Horario flexible", "Teletrabajo parcial"],
      description: "Buscamos desarrollo front end. React & TypeScript Pruebas automáticas CV a [redacted] o al [redacted].",
      url: `https://es.indeed.com/viewjob?jk=${KEY_A}`,
    });
  });

  it("keeps no markup, entity or contact in the output", () => {
    const text = JSON.stringify(offer);
    for (const forbidden of FORBIDDEN) expect(text, forbidden).not.toContain(forbidden);
  });

  it("matches the key in any case", () => {
    expect(parseOffer(offerPage(), KEY_A.toUpperCase())?.id).toBe(KEY_A);
  });

  it("is undefined when the page opened no offer (an unknown key)", () => {
    expect(parseOffer(resultsPage({ results: [] }), KEY_A)).toBeUndefined();
  });

  it("is undefined when the offer opened is another one", () => {
    expect(parseOffer(offerPage(), KEY_B)).toBeUndefined();
    expect(parseOffer(offerPage({ ...OFFER_BODY, jobKey: KEY_B }), KEY_A)).toBeUndefined();
  });

  it("leaves out what the offer does not hold", () => {
    const sparse = parseOffer(
      offerPage({ jobKey: KEY_A, jobInfoWrapperModel: { jobInfoModel: { jobInfoHeaderModel: { jobTitle: "Peón" }, jobMetadataHeaderModel: { jobType: null } } }, salaryInfoModel: null, benefitsModel: null }),
      KEY_A,
    );
    expect(sparse).toEqual({ id: KEY_A, title: "Peón", company: undefined, location: undefined, jobType: undefined, salary: undefined, benefits: [], description: undefined, url: `https://es.indeed.com/viewjob?jk=${KEY_A}` });
  });

  it("never throws on malformed input", () => {
    for (const html of ["", "<html></html>", "window._initialData={", 'window._initialData={"autoOpenTwoPaneViewjobResponse":5}', 'window._initialData={"autoOpenTwoPaneViewjobResponse":{"body":{"jobKey":"0123456789abcdef","jobInfoWrapperModel":[]}}}']) {
      expect(() => parseOffer(html, KEY_A), html).not.toThrow();
    }
    expect(parseOffer("", KEY_A)).toBeUndefined();
    expect(parseOffer(offerPage({ jobKey: KEY_A, jobInfoWrapperModel: 3, benefitsModel: { benefits: [1, null, { label: 2 }, "Seguro médico"] }, salaryInfoModel: [] }), KEY_A)).toBeUndefined();
  });
});
