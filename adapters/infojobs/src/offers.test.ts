import { describe, expect, it } from "vitest";
import { htmlToText, offerUrl, redactContacts } from "./offers.js";

describe("htmlToText", () => {
  it("keeps paragraphs apart and turns list items into dashes", () => {
    expect(htmlToText("<p>Uno</p><ul><li><span>a</span></li><li>b</li></ul><p>Dos</p>")).toBe("Uno\n\n- a\n- b\n\nDos");
  });

  it("turns br into a line break and drops attributes", () => {
    expect(htmlToText('<p style="margin:0">a<br/>b<BR>c</p>')).toBe("a\nb\nc");
  });

  it("decodes named and numeric entities once", () => {
    expect(htmlToText("&amp;lt; &#233; &#xE9;&nbsp;x &unknown;")).toBe("&lt; é é x &unknown;");
  });

  it("leaves an out-of-range numeric entity as it was", () => {
    expect(htmlToText("&#99999999999;")).toBe("&#99999999999;");
  });

  it("collapses runs of blank lines", () => {
    expect(htmlToText("<p>a</p><p></p><p></p><p></p><p>b</p>")).toBe("a\n\nb");
  });
});

describe("offerUrl", () => {
  const code = "abc123abc123abc123abc123";

  it("makes a protocol-relative link absolute and drops its tracking query", () => {
    expect(offerUrl("//www.infojobs.net/madrid/dev/of-iabc?applicationOrigin=x&page=1", code)).toBe(
      "https://www.infojobs.net/madrid/dev/of-iabc",
    );
  });

  it.each([undefined, null, 5, "", "//other.example/x", "https://www.infojobs.net/x"])(
    "falls back to the page built from the code for %j",
    (link) => {
      expect(offerUrl(link, code)).toBe(`https://www.infojobs.net/of-i${code}`);
    },
  );
});

describe("redactContacts", () => {
  it("replaces emails and Spanish phone numbers and leaves prices and years alone", () => {
    expect(redactContacts("Escribe a a.b@example.com o al +34 612-345-678. 45.000 € desde 2024")).toBe(
      "Escribe a [redacted] o al [redacted]. 45.000 € desde 2024",
    );
  });
});
