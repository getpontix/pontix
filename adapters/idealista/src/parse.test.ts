import { PontixError } from "@pontix/core/adapter";
import { describe, expect, it } from "vitest";
import { DETAIL_HTML, RENT_PAGE_HTML, SALE_PAGE_HTML } from "./__fixtures__/idealista.js";
import { parseListingDetail, parseListingPage, readBasics } from "./parse.js";
import { decodeEntities, parsePrice, redactContacts, spanishNumber } from "./text.js";

const code = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    return error instanceof PontixError ? error.code : "other";
  }
  return undefined;
};

describe("the rental results page", () => {
  const page = parseListingPage(RENT_PAGE_HTML, 1);

  it("reads the total from the heading, in Spanish number format, and the pagination", () => {
    expect(page.total).toBe(2455);
    expect(page.page).toBe(1);
    expect(page.hasNextPage).toBe(true);
  });

  it("reads one listing per card and skips the shared-rooms banner, which has no listing id", () => {
    expect(page.listings.map((listing) => listing.id)).toEqual(["113294207", "30808950", "81345801", "93918822", "102904714"]);
    expect(page.listings.length).toBe(5);
  });

  it("reads the price (1.200 -> 1200) and its monthly period", () => {
    const [first] = page.listings;
    expect(first).toMatchObject({ id: "113294207", url: "https://www.idealista.com/inmueble/113294207/", priceEur: 1200, pricePeriod: "month" });
  });

  it("reads size, rooms, floor and the rest of the card's facts", () => {
    expect(page.listings[0]).toMatchObject({
      title: "Piso en Calle Mayor, 1, Sol, Madrid",
      sizeM2: 40,
      rooms: 1,
      floor: "2ª planta",
      features: ["Garaje incluido", "exterior", "con ascensor"],
      published: "hace 14 minutos",
    });
  });

  it("names the agency only when a business advertises, and never reads a private advertiser", () => {
    expect(page.listings[0]?.agency).toBeUndefined();
    expect(page.listings[1]?.agency).toBe("Inmobiliaria Ejemplo");
    expect(JSON.stringify(page.listings[0])).not.toContain("agency");
  });

  it("leaves absent fields null instead of inventing them", () => {
    const studio = page.listings[1];
    expect(studio).toMatchObject({ rooms: null, sizeM2: 25, floor: "2ª planta", published: null });
  });

  it("keeps the card's short description and redacts phone numbers and emails in it", () => {
    const description = page.listings[0]?.description ?? "";
    expect(description).toContain("cocina integrada en el salón");
    expect(description).not.toMatch(/612|persona@example\.com/);
    expect(description).toContain("[redacted]");
  });

  it("reads the publication wording the cards use: yesterday, a date", () => {
    expect(page.listings.map((listing) => listing.published)).toEqual(expect.arrayContaining(["Publicado ayer"]));
    expect(page.listings.some((listing) => /^\d{2} dic$|^\d{2} \w{3}$/.test(listing.published ?? ""))).toBe(true);
  });
});

describe("the sale results page", () => {
  const page = parseListingPage(SALE_PAGE_HTML, 1);

  it("reads a sale price without a period, and the price before a reduction", () => {
    expect(page.total).toBe(6030);
    expect(page.listings[0]).toMatchObject({ priceEur: 610000, pricePeriod: null, previousPriceEur: 629900, rooms: 3, sizeM2: 136, floor: "3ª planta" });
    expect(page.listings[0]?.title).toBe("Piso en Calle del Mar, Malilla, València");
    expect(page.listings[1]).toMatchObject({ priceEur: 1790000 });
    expect(page.listings[1]).not.toHaveProperty("previousPriceEur");
  });

  it("reads a card whose floor text carries no floor, keeping what it says as features", () => {
    const last = page.listings.at(-1);
    expect(last).toMatchObject({ floor: null, features: ["exterior", "con ascensor"] });
  });
});

describe("a results page that is not one", () => {
  it("is upstream_changed when it has no cards and does not say that nothing matched", () => {
    expect(code(() => parseListingPage("<html><body><h1 id=\"h1-container\"><span>Resultados</span></h1></body></html>", 1))).toBe("upstream_changed");
    expect(code(() => parseListingPage("<html><body>hello</body></html>", 1))).toBe("upstream_changed");
  });

  it("is an empty search when the heading counts zero", () => {
    const page = parseListingPage('<h1 id="h1-container"><span id="h1-container__text">0 casas y pisos en alquiler en Madrid</span></h1>', 1);
    expect(page).toEqual({ total: 0, page: 1, hasNextPage: false, listings: [], skipped: 0 });
  });

  it("skips one card it cannot read and keeps the rest of the page", () => {
    const all = parseListingPage(RENT_PAGE_HTML, 1).listings.length;
    const noLink = RENT_PAGE_HTML.replace(/class="item-link /, 'class="x ');
    const kept = parseListingPage(noLink, 1);
    expect(kept.listings).toHaveLength(all - 1);
    expect(kept.skipped).toBe(1);
    expect(kept.listings.map((listing) => listing.id)).toEqual(parseListingPage(RENT_PAGE_HTML, 1).listings.slice(1).map((listing) => listing.id));
    const noPrice = RENT_PAGE_HTML.replace(/data-price="1\.200 €\/mes"/, "").replace(/<span class="item-price[^>]*>1\.200<span class="txt-big">€\/mes<\/span><\/span>/, "");
    expect(parseListingPage(noPrice, 1).listings).toHaveLength(all - 1);
  });

  it("is upstream_changed when no card at all can be read", () => {
    const noLinks = RENT_PAGE_HTML.replace(/class="item-link /g, 'class="x ');
    expect(code(() => parseListingPage(noLinks, 1))).toBe("upstream_changed");
  });

  it("reports no next page on the last page", () => {
    expect(parseListingPage(RENT_PAGE_HTML.replace('<li class="next">', '<li class="gone">'), 2)).toMatchObject({ page: 2, hasNextPage: false });
  });
});

describe("the listing page", () => {
  it("never takes the site's advertiser labels for a business name", () => {
    for (const label of ["Particular", "Profesional"]) {
      const html = DETAIL_HTML.replace(/(<div class="professional-name">\s*<div class="name">)[\s\S]*?(<\/div>)/, `$1${label}$2`);
      expect(html).toContain(`<div class="name">${label}</div>`);
      expect(parseListingDetail(html, "113294207")).not.toHaveProperty("agency");
    }
  });

  const detail = parseListingDetail(DETAIL_HTML, "113294207");

  it("reads title, operation, type, approximate zone and price", () => {
    expect(detail).toMatchObject({
      id: "113294207",
      url: "https://www.idealista.com/inmueble/113294207/",
      title: "Alquiler de piso en Calle Mayor, 1",
      operation: "rent",
      propertyType: "piso",
      location: "Sol, Madrid",
      priceEur: 1200,
      pricePeriod: "month",
      pricePerM2Eur: 30,
    });
  });

  it("reads sizes, rooms, bathrooms and floor", () => {
    expect(detail).toMatchObject({ sizeM2: 40, usableM2: null, rooms: 1, bathrooms: 1, floor: "2ª planta" });
  });

  it("keeps the feature lists as the site groups them, without the energy rows that hold only an icon", () => {
    expect(detail.featureGroups.map((group) => group.title)).toEqual(["Características básicas", "Edificio"]);
    expect(detail.featureGroups[0]?.items).toContain("Plaza de garaje incluida en el precio");
    expect(detail.featureGroups[1]?.items).toEqual(["2ª planta exterior", "Con ascensor"]);
  });

  it("decodes the description's entities and redacts contact details", () => {
    expect(detail.description).toContain("cocina integrada en el salón, un baño");
    expect(detail.description).toContain("habitación amplia y luminosa");
    expect(detail.description).not.toMatch(/612 34|persona@example\.com/);
    expect(detail.description).toContain("[redacted]");
  });

  it("never returns a private advertiser's name; there is no agency for a `Particular`", () => {
    expect(detail.agency).toBeUndefined();
    expect(JSON.stringify(detail)).not.toContain("Nombre Ejemplo");
  });

  it("names the business when the advertiser is not private, and the update text when the page has one", () => {
    const html = DETAIL_HTML.replace("Particular", "Inmobiliaria Ejemplo").replace("</main>", "<p>Anuncio actualizado el 8 de diciembre</p></main>");
    expect(parseListingDetail(html, "113294207")).toMatchObject({ agency: "Inmobiliaria Ejemplo", updatedAt: "el 8 de diciembre" });
  });

  it("is upstream_changed without its title or its price", () => {
    expect(code(() => parseListingDetail(DETAIL_HTML.replace("main-info__title-main", "x"), "1"))).toBe("upstream_changed");
    expect(code(() => parseListingDetail(DETAIL_HTML.replace(/info-data-price/g, "x").replace('class="price"', ""), "1"))).toBe("upstream_changed");
  });

  it("is upstream_changed on a page that is not a listing", () => {
    expect(code(() => parseListingDetail("<html><body>Hola</body></html>", "1"))).toBe("upstream_changed");
  });
});

describe("the text helpers", () => {
  it("reads Spanish numbers: thousands dots and decimal commas", () => {
    expect(spanishNumber("1.200")).toBe(1200);
    expect(spanishNumber("1.790.000")).toBe(1790000);
    expect(spanishNumber("30,50")).toBe(30.5);
    expect(spanishNumber("52")).toBe(52);
    expect(spanishNumber("abc")).toBeNull();
    expect(spanishNumber("")).toBeNull();
  });

  it("reads prices with and without the monthly period", () => {
    expect(parsePrice("1.200 €/mes")).toEqual({ amount: 1200, period: "month" });
    expect(parsePrice("1.200€/mes")).toEqual({ amount: 1200, period: "month" });
    expect(parsePrice("610.000 €")).toEqual({ amount: 610000, period: null });
    expect(parsePrice("Consultar precio")).toBeNull();
  });

  it("decodes named, decimal and hex entities, and leaves an unknown one alone", () => {
    expect(decodeEntities("Calle d&#039;Escalante &amp; &oacute;&ntilde; &#x2019; &nbsp;|&madeup;")).toBe("Calle d'Escalante & óñ ’  |&madeup;");
  });

  it("redacts emails and Spanish phones but not prices or years", () => {
    expect(redactContacts("Llama al 612 34 56 78, +34 91 234 56 78 o a a.b@x.es; 1.200 euros desde 2024")).toBe("Llama al [redacted], [redacted] o a [redacted]; 1.200 euros desde 2024");
  });

  it("classifies a card's facts", () => {
    expect(readBasics(["3 hab.", "136 m²", "Bajo exterior sin ascensor", "Garaje", "3 horas"])).toEqual({
      sizeM2: 136,
      rooms: 3,
      floor: "Bajo",
      features: ["exterior", "sin ascensor", "Garaje"],
      published: "hace 3 horas",
    });
  });
});
