import { describe, expect, it } from "vitest";
import { EXPERIENCE_CODES, MAX_PAGE, offerId, offerUrl, parseOfferUrl, PROVINCE_NAMES, provinceCode, REMOTE_CODES, searchUrl } from "./urls.js";

const BASE = "https://www.tecnoempleo.com/ofertas-trabajo/";
const OFFER = "https://www.tecnoempleo.com/senior-full-stack-engineer-java-react-ust/spring-boot-aws/rf-0bdf12de823403add440";

describe("provinceCode", () => {
  it("knows Madrid, Barcelona and the ends of the list", () => {
    expect(provinceCode("Madrid")).toBe(263);
    expect(provinceCode("Barcelona")).toBe(240);
    expect(provinceCode("A Coruña")).toBe(231);
    expect(provinceCode("Zaragoza")).toBe(282);
  });

  it("ignores case, accents, dots and extra spaces", () => {
    expect(provinceCode("MÁLAGA")).toBe(264);
    expect(provinceCode("malaga")).toBe(264);
    expect(provinceCode("  cordoba ")).toBe(249);
    expect(provinceCode("a coruna")).toBe(231);
    expect(provinceCode("Sta Cruz de  Tenerife")).toBe(272);
    expect(provinceCode("sta. cruz de tenerife")).toBe(272);
    expect(provinceCode("Alava")).toBe(232);
  });

  it("accepts the usual alternative spellings", () => {
    expect(provinceCode("Vizcaya")).toBe(241);
    expect(provinceCode("Guipúzcoa")).toBe(251);
    expect(provinceCode("Santa Cruz de Tenerife")).toBe(272);
  });

  it("is undefined for a name the site does not list", () => {
    expect(provinceCode("Atlantis")).toBeUndefined();
    expect(provinceCode("")).toBeUndefined();
  });

  it("has a code for every listed name, 52 of them, each distinct", () => {
    expect(PROVINCE_NAMES).toHaveLength(52);
    const codes = PROVINCE_NAMES.map((name) => provinceCode(name));
    expect(codes.every((code) => code !== undefined)).toBe(true);
    expect(new Set(codes).size).toBe(52);
  });
});

describe("searchUrl", () => {
  it("is the bare search with no filters", () => {
    expect(searchUrl({})).toBe(BASE);
  });

  it("spells every filter the way the form does, in a fixed order, with the page last", () => {
    expect(searchUrl({ keyword: "react", province: "Madrid", remote: "remote", experience: "3-5y", page: 2 })).toBe(
      `${BASE}?te=react&pr=,263,&en_remoto=,1,&ex=,6,&pagina=2`,
    );
  });

  it("leaves unset filters out and omits pagina on page 1", () => {
    expect(searchUrl({ keyword: "java", page: 1 })).toBe(`${BASE}?te=java`);
    expect(searchUrl({ province: "valencia" })).toBe(`${BASE}?pr=,279,`);
    expect(searchUrl({ page: 3 })).toBe(`${BASE}?pagina=3`);
  });

  it("encodes the keyword and ignores a blank one", () => {
    expect(searchUrl({ keyword: " c# & .net " })).toBe(`${BASE}?te=c%23%20%26%20.net`);
    expect(searchUrl({ keyword: "   " })).toBe(BASE);
  });

  it("maps remote modes and experience levels to the site's codes", () => {
    expect(REMOTE_CODES).toEqual({ remote: 1, onsite: 2, hybrid: 3 });
    expect(EXPERIENCE_CODES).toEqual({ none: 1, "1y": 3, "2y": 4, "3y": 5, "3-5y": 6, "5y+": 7, "10y+": 8 });
    expect(searchUrl({ remote: "hybrid", experience: "10y+" })).toBe(`${BASE}?en_remoto=,3,&ex=,8,`);
    expect(searchUrl({ remote: "onsite", experience: "none" })).toBe(`${BASE}?en_remoto=,2,&ex=,1,`);
  });

  it("rejects an unknown province, naming the ones it knows", () => {
    expect(() => searchUrl({ province: "Atlantis" })).toThrowError(expect.objectContaining({ code: "invalid_input", message: expect.stringContaining("Madrid") }));
  });

  it("rejects a remote mode or experience level that is not one of the lists, and a bad page", () => {
    expect(() => searchUrl({ remote: "anywhere" as never })).toThrowError(expect.objectContaining({ code: "invalid_input" }));
    expect(() => searchUrl({ experience: "20y" as never })).toThrowError(expect.objectContaining({ code: "invalid_input" }));
    for (const page of [0, -1, 1.5, MAX_PAGE + 1]) {
      expect(() => searchUrl({ page }), String(page)).toThrowError(expect.objectContaining({ code: "invalid_input" }));
    }
  });
});

describe("parseOfferUrl and offerUrl", () => {
  it("reads the id of an offer URL and gives back its canonical form without query or fragment", () => {
    expect(parseOfferUrl(OFFER)).toEqual({ id: "0bdf12de823403add440", url: OFFER });
    expect(parseOfferUrl(`${OFFER}?utm_source=x#top`)).toEqual({ id: "0bdf12de823403add440", url: OFFER });
    expect(parseOfferUrl(`  ${OFFER}/ `)?.id).toBe("0bdf12de823403add440");
    expect(offerUrl(OFFER)).toBe(OFFER);
  });

  it("rejects every other host, scheme and lookalike", () => {
    for (const bad of [
      "https://evil.example/slug/rf-0bdf12de823403add440",
      "https://www.tecnoempleo.com.evil.example/slug/rf-0bdf12de823403add440",
      "https://tecnoempleo.com/slug/rf-0bdf12de823403add440",
      "https://user:pass@www.tecnoempleo.com/slug/rf-0bdf12de823403add440",
      "http://www.tecnoempleo.com/slug/rf-0bdf12de823403add440",
      "https://www.tecnoempleo.com@evil.example/slug/rf-0bdf12de823403add440",
    ]) {
      expect(parseOfferUrl(bad), bad).toBeUndefined();
      expect(() => offerUrl(bad), bad).toThrowError(expect.objectContaining({ code: "invalid_input" }));
    }
  });

  it("rejects a page on the right host that is not an offer, and text that is not a URL", () => {
    for (const bad of ["https://www.tecnoempleo.com/ofertas-trabajo/?te=react", "https://www.tecnoempleo.com/ust-trabajo", "https://www.tecnoempleo.com/slug/rf-xyz", "not a url", ""]) {
      expect(parseOfferUrl(bad), bad).toBeUndefined();
    }
  });
});

describe("offerId", () => {
  it("takes a bare hex id, in any case", () => {
    expect(offerId("0bdf12de823403add440")).toBe("0bdf12de823403add440");
    expect(offerId(" 0BDF12DE823403ADD440 ")).toBe("0bdf12de823403add440");
  });

  it("derives the id from an offer URL on the site's host", () => {
    expect(offerId(OFFER)).toBe("0bdf12de823403add440");
  });

  it("rejects a URL on another host and anything else", () => {
    for (const bad of ["https://evil.example/x/rf-0bdf12de823403add440", "0bdf", "../etc/passwd", ""]) {
      expect(() => offerId(bad), bad).toThrowError(expect.objectContaining({ code: "invalid_input" }));
    }
  });
});
