import { describe, expect, it } from "vitest";
import {
  CARD_HYBRID, CARD_SELTIME, CARD_UST, EMPTY_PAGE_HTML, FACTS_LIST_HTML, JOB_POSTING, LAST_PAGE_NAV, OFFER_PAGE_HTML, offerPageHtml, SEARCH_PAGE_HTML, searchPageHtml,
} from "./__fixtures__/tecnoempleo.js";
import { isoDate, parseOfferPage, parseSearchPage, readJobPosting, remoteModeOf } from "./parse.js";

const clone = <T>(value: T): T => structuredClone(value);

describe("isoDate", () => {
  it("turns dd/mm/yyyy into yyyy-mm-dd", () => {
    expect(isoDate("21/12/2026")).toBe("2026-12-21");
    expect(isoDate(" 01/02/2027 ")).toBe("2027-02-01");
  });

  it("is undefined for anything that is not a real date", () => {
    for (const bad of ["31/02/2026", "2026-12-21", "21/12/26", "", "ayer"]) expect(isoDate(bad), bad).toBeUndefined();
  });
});

describe("remoteModeOf", () => {
  it("reads the three modes as the site words them, and leaves a bare city undefined", () => {
    expect(remoteModeOf("100% remoto")).toBe("remote");
    expect(remoteModeOf("Híbrido")).toBe("hybrid");
    expect(remoteModeOf("hibrido")).toBe("hybrid");
    expect(remoteModeOf("Presencial")).toBe("onsite");
    expect(remoteModeOf("Madrid")).toBeUndefined();
    expect(remoteModeOf(undefined)).toBeUndefined();
  });
});

describe("parseSearchPage", () => {
  const page = parseSearchPage(SEARCH_PAGE_HTML);

  it("returns every card and says another page follows", () => {
    expect(page.offers).toHaveLength(3);
    expect(page.hasNextPage).toBe(true);
  });

  it("reads a remote card the site marks as updated", () => {
    expect(page.offers[0]).toEqual({
      id: "0bdf12de823403add440",
      url: "https://www.tecnoempleo.com/senior-full-stack-engineer-java-react-ust/spring-boot-aws/rf-0bdf12de823403add440",
      title: "Senior Full Stack Engineer - Java / React",
      company: "UST",
      workplace: "100% remoto",
      remoteMode: "remote",
      postedAt: "2026-12-21",
      updated: true,
      skills: ["Java", "Spring Boot", "React"],
      snippet: "¡Seguimos buscando talento…y nos encantaría que te unieras a nuestro equipo! Para que nos conozcas algo mejor, UST es una multinacional norteamericana certificada como ...",
      role: "Programador",
    });
  });

  it("reads a card without the updated badge and keeps its own skills", () => {
    expect(page.offers[1]).toMatchObject({
      id: "69c6116ed2fc931ef643",
      title: "Desarrolladores Full Stack - React / Node.js",
      company: "Seltime",
      postedAt: "2026-12-18",
      updated: false,
      skills: ["React", "Nodejs", "Drupal"],
      role: "Analista Programador",
    });
  });

  it("reads a hybrid card: the city is the workplace and the mode comes from the parentheses", () => {
    expect(page.offers[2]).toMatchObject({ workplace: "Madrid", remoteMode: "hybrid", postedAt: "2026-12-18", role: "Programador" });
    expect(page.offers[2]?.title).toBeTruthy();
    expect(page.offers[2]?.company).toBeTruthy();
  });

  it("unescapes the entities in a title", () => {
    const card = CARD_SELTIME.replace('title="Desarrolladores Full Stack - React / Node.js"', 'title="Dev &amp; Ops &quot;Senior&quot; &iexcl;ya!"');
    expect(parseSearchPage(searchPageHtml([card])).offers[0]?.title).toBe('Dev & Ops "Senior" ¡ya!');
  });

  it("says there is no next page when the pagination has no link past the active one", () => {
    expect(parseSearchPage(searchPageHtml([CARD_UST], LAST_PAGE_NAV)).hasNextPage).toBe(false);
  });

  it("says there is no next page when there is no pagination at all", () => {
    expect(parseSearchPage(searchPageHtml([CARD_UST], "")).hasNextPage).toBe(false);
  });

  it("does not take a link to some other page for the next one", () => {
    const nav = LAST_PAGE_NAV.replace("</ul>", "<li><a href='https://www.tecnoempleo.com/ofertas-trabajo/?pagina=9'>9</a></li></ul>");
    expect(parseSearchPage(searchPageHtml([CARD_UST], nav)).hasNextPage).toBe(false);
  });

  it("leaves a missing field undefined instead of failing the card", () => {
    const bare = CARD_SELTIME.replace(/<a title="Ofertas de Empleo[^>]*>[^<]*<\/a>/, "")
      .replace(/<span class="d-block d-lg-none[\s\S]*?<\/span>/, "")
      .replace(/<span class="badge[^>]*>[^<]*<\/span>/g, "")
      .replace(/<div class="col-12 col-lg-3[\s\S]*?<\/div>/, "");
    const [offer] = parseSearchPage(searchPageHtml([bare])).offers;
    expect(offer).toMatchObject({ id: "69c6116ed2fc931ef643", title: "Desarrolladores Full Stack - React / Node.js", skills: [], updated: false });
    expect(offer?.company).toBeUndefined();
    expect(offer?.workplace).toBeUndefined();
    expect(offer?.remoteMode).toBeUndefined();
    expect(offer?.postedAt).toBeUndefined();
    expect(offer?.role).toBeUndefined();
  });

  it("skips a card with no usable link and keeps the others", () => {
    const broken = CARD_UST.replace(/rf-0bdf12de823403add440/g, "x");
    const alien = CARD_SELTIME.replace(/https:\/\/www\.tecnoempleo\.com\/desarrolladores/g, "https://evil.example/desarrolladores");
    expect(parseSearchPage(searchPageHtml([broken, alien, CARD_HYBRID])).offers.map((offer) => offer.id)).toHaveLength(1);
  });

  it("reads an empty results page as no offers and no next page", () => {
    expect(parseSearchPage(EMPTY_PAGE_HTML)).toEqual({ offers: [], hasNextPage: false });
    expect(parseSearchPage('<h1>Sin resultados</h1><p>No se han encontrado ofertas</p>')).toEqual({ offers: [], hasNextPage: false });
  });

  it("reads a page past the last one as empty, and not a page within range", () => {
    const html = searchPageHtml([], "", 56);
    expect(parseSearchPage(html, 3)).toEqual({ offers: [], hasNextPage: false });
    expect(() => parseSearchPage(html, 2)).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => parseSearchPage(html)).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });

  it("does not take a heading without a number for an empty result", () => {
    expect(() => parseSearchPage('<h1>Ofertas de trabajo de react</h1><div></div>')).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });

  it("redacts emails and phone numbers in a card's snippet", () => {
    const card = CARD_SELTIME.replace("SELTIME compañía española", "Escribe a rrhh@example.com o llama al 612 345 678. SELTIME compañía española");
    const snippet = parseSearchPage(searchPageHtml([card])).offers[0]?.snippet;
    expect(snippet).toMatch(/^Escribe a \[redacted\] o llama al \[redacted\]\. SELTIME/);
  });

  it("says upstream_changed for a page that is not a results page", () => {
    for (const html of ["", "<html><body>Please enable JavaScript</body></html>", "<h1>Verifying you are human</h1>"]) {
      expect(() => parseSearchPage(html), html).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    }
  });

  it("says upstream_changed when the heading counts offers but no card is there, or no card has a link", () => {
    expect(() => parseSearchPage(searchPageHtml([]))).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => parseSearchPage(searchPageHtml([CARD_UST.replace(/rf-0bdf12de823403add440/g, "x")]))).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("parseOfferPage", () => {
  const offer = parseOfferPage(OFFER_PAGE_HTML);

  it("reads the posting's own fields", () => {
    expect(offer).toMatchObject({
      title: "Senior Full Stack Engineer - Java / React",
      company: "UST",
      logo: "https://www.tecnoempleo.com/logotipos/206894.png?02",
      datePosted: "2026-12-21",
      employmentType: "FULL_TIME",
      remote: true,
      location: { locality: "Madrid", region: "Madrid", country: "ES" },
      applicantLocationRequirements: ["Spain"],
    });
    expect(offer.validThrough).toBeUndefined();
    expect(offer.baseSalary).toBeUndefined();
  });

  it("gives the description the page shows, with its punctuation, as one line of plain text", () => {
    expect(offer.description).toBe("Seguimos buscando talento, y nos encantaría que te unieras a nuestro equipo. ¿Qué buscamos? - Java & React.");
  });

  it("falls back to the JobPosting description when the page has no description block", () => {
    const description = parseOfferPage(offerPageHtml(JOB_POSTING, FACTS_LIST_HTML, "")).description;
    expect(description).toMatch(/^Seguimos buscando talentoy/);
    expect(description).not.toMatch(/[\n\t]|\s{2}|<|&\w+;/);
  });

  it("reads a description block without a heading", () => {
    const block = `<div itemprop="description" class="mt-4"><div class="fs--16">Sin título, pero con texto.</div></div>`;
    expect(parseOfferPage(offerPageHtml(JOB_POSTING, FACTS_LIST_HTML, block)).description).toBe("Sin título, pero con texto.");
  });

  it("falls back to the JobPosting description when the block is blank or nests divs", () => {
    const blank = `<div itemprop="description" class="mt-4"><h2>Descripción</h2><div class="fs--16"> <br/> </div></div>`;
    const nested = `<div itemprop="description" class="mt-4"><h2>Descripción</h2><div class="fs--16">Antes <div>dentro</div> después</div></div>`;
    for (const block of [blank, nested]) {
      expect(parseOfferPage(offerPageHtml(JOB_POSTING, FACTS_LIST_HTML, block)).description).toMatch(/^Seguimos buscando talentoy/);
    }
  });

  it("redacts contact details in the page's description block", () => {
    const block = `<div itemprop="description" class="mt-4"><h2>Descripción</h2><div class="fs--16">Escribe a rrhh@example.com.</div></div>`;
    expect(parseOfferPage(offerPageHtml(JOB_POSTING, FACTS_LIST_HTML, block)).description).toBe("Escribe a [redacted].");
  });

  it("reads the facts list: experience, contract, workday, function and skills", () => {
    expect(offer).toMatchObject({ experience: "Más de 5 años", contractType: "Indefinido", workday: "Jornada completa", role: "Programador", skills: ["Java", "Spring Boot", "React", "AWS", "Node.js"] });
  });

  it("reads the facts list, not the header menu that comes before it", () => {
    expect(offer.skills).not.toContain("Acceso");
  });

  it("strips tags and entities from a description, and redacts contact details", () => {
    const posting = { ...clone(JOB_POSTING), description: "<p>Escribe a&nbsp;rrhh@example.com o llama al 612 345 678.</p><ul><li>5 años &amp; más</li></ul>" };
    expect(parseOfferPage(offerPageHtml(posting, FACTS_LIST_HTML, "")).description).toBe("Escribe a [redacted] o llama al [redacted]. 5 años & más");
  });

  it("reads remote as false when the job is not marked as telecommuting", () => {
    const { jobLocationType: _removed, ...onsite } = clone(JOB_POSTING) as Record<string, unknown>;
    expect(parseOfferPage(offerPageHtml(onsite)).remote).toBe(false);
  });

  it("reads validThrough, several employment types, several requirements and a salary range", () => {
    const posting = {
      ...clone(JOB_POSTING),
      validThrough: "2027-01-31",
      employmentType: ["FULL_TIME", "CONTRACTOR"],
      applicantLocationRequirements: [{ "@type": "Country", name: "Spain" }, { "@type": "Country", name: "Portugal" }],
      baseSalary: { "@type": "MonetaryAmount", currency: "EUR", value: { "@type": "QuantitativeValue", minValue: 40000, maxValue: "50000", unitText: "YEAR" } },
    };
    expect(parseOfferPage(offerPageHtml(posting))).toMatchObject({
      validThrough: "2027-01-31",
      employmentType: "FULL_TIME, CONTRACTOR",
      applicantLocationRequirements: ["Spain", "Portugal"],
      baseSalary: { currency: "EUR", min: 40000, max: 50000, value: undefined, unit: "YEAR" },
    });
  });

  it("reads a single-figure salary", () => {
    const posting = { ...clone(JOB_POSTING), baseSalary: { currency: "EUR", value: 30000 } };
    expect(parseOfferPage(offerPageHtml(posting)).baseSalary).toMatchObject({ currency: "EUR", value: 30000 });
  });

  it("leaves missing fields undefined and still answers with what is there", () => {
    const minimal = parseOfferPage(offerPageHtml({ "@type": "JobPosting", title: "Dev" }, "", ""));
    expect(minimal).toMatchObject({ title: "Dev", remote: false, applicantLocationRequirements: [], skills: [] });
    expect(minimal.company).toBeUndefined();
    expect(minimal.location).toBeUndefined();
    expect(minimal.description).toBeUndefined();
    expect(minimal.experience).toBeUndefined();
  });

  it("copes with the raw tabs and newlines a page may leave inside the JSON strings", () => {
    const html = `<script type="application/ld+json">{"@type":"JobPosting","title":"Dev","description":"uno\n\tdos"}</script>`;
    expect(parseOfferPage(html).description).toBe("uno dos");
  });
});

describe("readJobPosting", () => {
  it("accepts a @type given as an array that includes JobPosting", () => {
    const posting = { "@type": ["Thing", "JobPosting"], title: "A" };
    expect(readJobPosting(`<script type="application/ld+json">${JSON.stringify(posting)}</script>`)).toEqual(posting);
  });

  it("finds the JobPosting among several scripts, in an array or in a @graph", () => {
    const posting = { "@type": "JobPosting", title: "A" };
    const other = { "@type": "BreadcrumbList" };
    const wrap = (data: unknown): string => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
    expect(readJobPosting(wrap(other) + wrap(posting))).toEqual(posting);
    expect(readJobPosting(wrap([other, posting]))).toEqual(posting);
    expect(readJobPosting(wrap({ "@graph": [other, posting] }))).toEqual(posting);
  });

  it("says upstream_changed when there is no JobPosting, the script is not JSON, or there is no script", () => {
    for (const html of ["<html></html>", '<script type="application/ld+json">{nope</script>', '<script type="application/ld+json">{"@type":"Organization"}</script>']) {
      expect(() => readJobPosting(html), html).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    }
  });
});
