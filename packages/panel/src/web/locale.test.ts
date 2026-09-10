import { describe, expect, it } from "vitest";
import { asLocale, pickLocale } from "./locale.js";

describe("choosing the panel's language", () => {
  it("prefers what the reader last chose over what the browser asks for", () => {
    expect(pickLocale("es", ["en-GB", "en"])).toBe("es");
  });

  it("ignores a remembered value it does not speak", () => {
    // localStorage is writable by anything else on this origin, and a value
    // from an older or newer panel must not leave the page untranslated.
    expect(pickLocale("de", ["es-ES"])).toBe("es");
    expect(pickLocale("", ["es-ES"])).toBe("es");
  });

  it("walks the browser's list in order rather than taking the first tag it can match", () => {
    expect(pickLocale(null, ["de-DE", "es-ES", "en"])).toBe("es");
  });

  it("matches on the primary subtag", () => {
    // Somebody asking for es-419 wants Spanish, and there is no version of this
    // panel that has es-419 and not es.
    expect(pickLocale(null, ["es-419"])).toBe("es");
    expect(pickLocale(null, ["ES-es"])).toBe("es");
  });

  it("falls back to English rather than to nothing", () => {
    expect(pickLocale(null, ["de-DE", "fr"])).toBe("en");
    expect(pickLocale(null, [])).toBe("en");
  });
});

describe("recognising a language tag", () => {
  it("accepts only what the panel has strings for", () => {
    expect(asLocale("es")).toBe("es");
    expect(asLocale("en")).toBe("en");
    expect(asLocale("es-ES")).toBeUndefined();
    expect(asLocale("de")).toBeUndefined();
  });
});
