import { describe, expect, it } from "vitest";
import { NOT_FOUND_HTML, pageHtml, RENT_CARDS, RENT_DETAIL_HTML, RENT_DETAIL_PROPS, RENT_PAGE_HTML, SALE_DETAIL_HTML, SALE_DETAIL_PROPS, SALE_PAGE_HTML, searchProps } from "./__fixtures__/fotocasa.js";
import { parseListingDetail, parseListingPage, readInitialProps } from "./parse.js";

const clone = <T>(value: T): T => structuredClone(value);

describe("readInitialProps", () => {
  it("reads the embedded JSON whatever the attribute order of its script tag", () => {
    expect(readInitialProps('<script id="__initial_props__" type="application/json">{"a":1}</script>')).toEqual({ a: 1 });
    expect(readInitialProps('<html><script type="application/json" id="__initial_props__">{"a":1}</script><script>var x</script>')).toEqual({ a: 1 });
  });

  it("says upstream_changed when the script is gone, unterminated, not JSON, or not an object", () => {
    for (const html of ["<html></html>", '<script id="__initial_props__">{"a":1}', '<script id="__initial_props__">{nope</script>', '<script id="__initial_props__">[1]</script>']) {
      expect(() => readInitialProps(html), html).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    }
  });
});

describe("parseListingPage", () => {
  const page = parseListingPage(RENT_PAGE_HTML, 1);

  it("returns the total, the page and whether another follows", () => {
    expect(page).toMatchObject({ total: 170, page: 1, hasNextPage: true, skipped: 0 });
    expect(page.listings).toHaveLength(RENT_CARDS.length);
    expect(parseListingPage(RENT_PAGE_HTML, 6).hasNextPage).toBe(false);
  });

  it("reads a rental card: id, absolute url, price per month, size, rooms, place, coordinates and date", () => {
    expect(page.listings[0]).toEqual({
      id: "190003842",
      url: "https://www.fotocasa.es/es/alquiler/vivienda/madrid-capital/calefaccion/190003842/d",
      propertyType: "Flat",
      propertySubtype: "Flat",
      priceEur: 1100,
      pricePeriod: "month",
      sizeM2: 45,
      rooms: 2,
      bathrooms: 1,
      location: "Juan del Risco , Berruguete",
      district: "Tetuán",
      neighborhood: "Berruguete",
      municipality: "Madrid",
      zipCode: "28039",
      latitude: 40.4585,
      longitude: -3.7034,
      features: ["heating"],
      temporary: true,
      description: expect.stringContaining("CONTRATO DE TEMPORADA"),
      published: "2026-06-17",
      agency: "VIVIENDA2",
    });
  });

  it("flags amenities by the site's key and leaves out the numeric fields", () => {
    expect(page.listings[1]?.features).toEqual(["air_conditioner", "heating", "elevator", "furnished"]);
  });

  it("reads a sale: no price period", () => {
    const sale = parseListingPage(SALE_PAGE_HTML, 1);
    expect(sale.total).toBe(1443);
    expect(sale.listings[0]).toMatchObject({ id: "190394890", priceEur: 158000, pricePeriod: null, sizeM2: 54, rooms: null, bathrooms: 1, temporary: false });
  });

  it("never returns a private advertiser's name, and redacts the phone and email in the text", () => {
    const privateListing = page.listings[2];
    expect(privateListing).toBeDefined();
    expect(privateListing).not.toHaveProperty("agency");
    expect(JSON.stringify(privateListing)).not.toMatch(/\bANA\b|EJEMPLO|612|example\.com/i);
    expect(privateListing?.description).toBe("Piso reformado en Chamberí, muy luminoso. Llamar al [redacted] o escribir a [redacted] para visitarlo.");
  });

  it("does not name an advertiser whose type it does not know", () => {
    const cards = clone(RENT_CARDS);
    (cards[0] as { clientType: string }).clientType = "something-new";
    expect(parseListingPage(pageHtml(searchProps(cards, 3)), 1).listings[0]).not.toHaveProperty("agency");
  });

  it("skips only the card it cannot read, and counts it", () => {
    const cards = clone(RENT_CARDS) as Record<string, unknown>[];
    cards[0] = { ...cards[0], rawPrice: 0 };
    cards[1] = { ...cards[1], periodicityId: 7 };
    cards.push({ nonsense: true }, "not an object" as never);
    const result = parseListingPage(pageHtml(searchProps(cards, 170)), 1);
    expect(result.skipped).toBe(4);
    expect(result.listings.map((listing) => listing.id)).toEqual(["188436459"]);
  });

  it("is upstream_changed when it can read none of the page's cards", () => {
    const cards = (clone(RENT_CARDS) as Record<string, unknown>[]).map((card) => ({ ...card, rawPrice: undefined }));
    expect(() => parseListingPage(pageHtml(searchProps(cards, 170)), 1)).toThrow(expect.objectContaining({ code: "upstream_changed" }));
  });

  it("answers an empty search as empty, and a page past the last one as empty", () => {
    expect(parseListingPage(pageHtml(searchProps([], 0)), 1)).toEqual({ total: 0, page: 1, hasNextPage: false, listings: [], skipped: 0 });
    expect(parseListingPage(pageHtml(searchProps([], 14)), 9)).toMatchObject({ total: 14, listings: [], hasNextPage: false });
  });

  it("never reads the similar listings the site adds from other places", () => {
    const props = searchProps([], 0) as { initialSearch: { result: Record<string, unknown> } };
    props.initialSearch.result["adjacentRealEstates"] = clone(RENT_CARDS);
    expect(parseListingPage(pageHtml(props), 1).listings).toEqual([]);
  });

  it("says upstream_changed when the data lost its shape, or a page that should hold results holds none", () => {
    const bad = [
      pageHtml({}),
      pageHtml({ initialSearch: {} }),
      pageHtml({ initialSearch: { result: { count: "170", realEstates: [] } } }),
      pageHtml({ initialSearch: { result: { count: 170 } } }),
      pageHtml(searchProps([], 170)),
      "<html>blocked</html>",
    ];
    for (const html of bad) expect(() => parseListingPage(html, 1), html.slice(0, 80)).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("parseListingDetail", () => {
  it("still links to the listing under its operation when the page gives no link of its own", () => {
    const props = clone(RENT_DETAIL_PROPS) as { realEstateAdDetailEntityV2: { uris: unknown[] } };
    props.realEstateAdDetailEntityV2.uris = [];
    const outcome = parseListingDetail(pageHtml(props), "190570056");
    expect(outcome).toMatchObject({ found: true, listing: { url: "https://www.fotocasa.es/es/alquiler/vivienda/espana/anuncio/190570056/d" } });
  });

  it("reads a rental listing", () => {
    const outcome = parseListingDetail(RENT_DETAIL_HTML, "190570056");
    expect(outcome).toEqual({
      found: true,
      listing: {
        id: "190570056",
        url: "https://www.fotocasa.es/es/alquiler/vivienda/madrid-capital/aire-acondicionado-calefaccion-zona-comunitaria-ascensor-amueblado/190570056/d",
        title: "Estudio de alquiler en Diego de León",
        operation: "rent",
        propertyType: "Flat",
        propertySubtype: "Study",
        street: "Diego de León",
        neighborhood: "Castellana",
        district: "Barrio de Salamanca",
        municipality: "Madrid",
        province: "Madrid",
        zipCode: "28006",
        latitude: 40.4351,
        longitude: -3.6849,
        priceEur: 1850,
        pricePeriod: "month",
        sizeM2: 35,
        rooms: null,
        bathrooms: 1,
        floor: null,
        antiquity: "50 a 70 años",
        conservation: null,
        orientation: "Este",
        elevator: true,
        furnished: true,
        temporary: true,
        extras: ["Aire acondicionado", "Armarios", "Calefacción", "Zona comunitaria", "Ascensor", "Amueblado", "Puerta Blindada", "Cocina Equipada"],
        description: expect.stringContaining("HousinGo presenta"),
        published: "2026-08-27",
        agency: "HOUSINGO BY DAVID DE GEA",
      },
    });
  });

  it("reads a sale: price without a period, the floor and the state as the site words them", () => {
    const outcome = parseListingDetail(SALE_DETAIL_HTML, "190394890");
    expect(outcome.found && outcome.listing).toMatchObject({ operation: "sale", priceEur: 158000, pricePeriod: null, floor: "Bajos", conservation: "Reformado", elevator: false, furnished: false, street: "Calle Pintor Matarana" });
  });

  it("redacts phones and emails in the description, and names no advertiser that is not a business", () => {
    const props = clone(RENT_DETAIL_PROPS);
    props.realEstateAdDetailEntityV2.description = "Visitas: 612 34 56 78 o ana@example.com";
    props.realEstateAdDetailEntityV2.agency.type = "particular";
    props.realEstateAdDetailEntityV2.agency.alias = "ANA";
    const outcome = parseListingDetail(pageHtml(props), "190570056");
    expect(outcome.found && outcome.listing.description).toBe("Visitas: [redacted] o [redacted]");
    expect(outcome.found && outcome.listing).not.toHaveProperty("agency");
  });

  it("is `found: false` for the search page the site sends an id under the wrong operation to", () => {
    expect(parseListingDetail(NOT_FOUND_HTML, "190570056")).toEqual({ found: false });
  });

  it("says upstream_changed when the listing lost its data, its price or its title, or is another listing", () => {
    const noPrice = clone(SALE_DETAIL_PROPS) as { realEstateAdDetailEntityV2: { price: unknown } };
    noPrice.realEstateAdDetailEntityV2.price = { amount: 0, periodicity: 0 };
    const noTitle = clone(SALE_DETAIL_PROPS) as { propertyTitle: unknown };
    noTitle.propertyTitle = "";
    const unknownRate = clone(SALE_DETAIL_PROPS) as { realEstateAdDetailEntityV2: { price: unknown } };
    unknownRate.realEstateAdDetailEntityV2.price = { amount: 100, periodicity: 9 };
    for (const html of [pageHtml({ realEstate: {} }), pageHtml(noPrice), pageHtml(noTitle), pageHtml(unknownRate), "<html></html>"]) {
      expect(() => parseListingDetail(html, "190394890"), html.slice(0, 60)).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    }
    expect(() => parseListingDetail(SALE_DETAIL_HTML, "1")).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });
});
