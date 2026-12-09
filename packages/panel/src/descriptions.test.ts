import { describe, expect, it } from "vitest";
import { readDescriptions } from "./descriptions.js";

describe("readDescriptions", () => {
  it("keeps locale-keyed strings, trimmed and capped", () => {
    expect(readDescriptions({ en: "  Hello.  ", "pt-BR": "x".repeat(400) })).toEqual({
      en: "Hello.",
      "pt-BR": "x".repeat(300),
    });
  });

  it("drops bad keys and values one by one", () => {
    expect(readDescriptions({ en: "ok", ES: "no", eng: "no", "es-es": "no", fr: "   ", de: 5 })).toEqual({ en: "ok" });
  });

  it("answers undefined when nothing usable remains", () => {
    for (const value of [undefined, null, "x", ["en"], {}, { en: "" }]) expect(readDescriptions(value)).toBeUndefined();
  });
});
