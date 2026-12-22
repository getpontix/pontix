import { describe, expect, it } from "vitest";
import { collapseWhitespace, decodeEntities, htmlToParagraphs, htmlToText, linksToText, redactContacts } from "./text.js";

describe("decodeEntities", () => {
  it("decodes named, decimal and hexadecimal entities", () => {
    expect(decodeEntities("Inform&aacute;tica &amp; redes &#8211; &#x20AC; 5&nbsp;000 &iquest;s&iacute;?")).toBe("Informática & redes – € 5 000 ¿sí?");
  });

  it("leaves an unknown name and an out-of-range number as written", () => {
    expect(decodeEntities("&nope; &#99999999; &#xD800;")).toBe("&nope; &#99999999; &#xD800;");
  });
});

describe("collapseWhitespace", () => {
  it("turns runs of spaces, tabs and newlines into one space and trims", () => {
    expect(collapseWhitespace("  a \t\n b\n\n c  ")).toBe("a b c");
  });
});

describe("htmlToText", () => {
  it("drops tags, keeps the words apart at breaks and block ends, decodes entities and collapses whitespace", () => {
    expect(htmlToText("<p>Hola&nbsp;mundo</p><ul><li>uno</li><li>dos<br/>tres</li></ul>\n  <b>cuatro</b>")).toBe("Hola mundo uno dos tres cuatro");
  });

  it("drops scripts and styles with their content", () => {
    expect(htmlToText("a<script>var x = '<b>';</script>b<style>p{}</style>c")).toBe("a b c");
  });

  it("does not decode twice: an escaped tag stays text", () => {
    expect(htmlToText("&lt;b&gt;bold&lt;/b&gt;")).toBe("<b>bold</b>");
  });
});

describe("redactContacts", () => {
  it("replaces Spanish phone numbers however they are written", () => {
    for (const phone of ["612345678", "612 34 56 78", "612-345-678", "+34 612 345 678", "0034612345678", "912 345 678"]) {
      expect(redactContacts(`Llamar al ${phone} por la tarde`), phone).toBe("Llamar al [redacted] por la tarde");
    }
  });

  it("replaces emails", () => {
    expect(redactContacts("Envía tu CV a rrhh.ejemplo+it@example.co.uk ya")).toBe("Envía tu CV a [redacted] ya");
  });

  it("leaves salaries, years and short numbers alone", () => {
    const text = "Salario 45.000 - 55.000 € brutos/año, más de 5 años de experiencia, 35.000 empleados, ref 12345";
    expect(redactContacts(text)).toBe(text);
  });
});

describe("redactContacts across Europe", () => {
  it("replaces international numbers however they are written", () => {
    for (const phone of ["+49 151 23456789", "+49 (0) 30 1234567", "0049 30 1234567", "+33 1 23 45 67 89", "+31-6-12345678", "+351 912 345 678"]) {
      expect(redactContacts(`Tel: ${phone}, mañana`), phone).toBe("Tel: [redacted], mañana");
    }
  });

  it("replaces national numbers that start with a trunk 0", () => {
    for (const phone of ["030 1234567", "0151 23456789", "01 23 45 67 89", "06-12345678", "030/12345678"]) {
      expect(redactContacts(`Anruf unter ${phone}.`), phone).toBe("Anruf unter [redacted].");
    }
  });

  it("leaves salaries, dates, references and the portal's ids alone", () => {
    const text = "Gehalt 45.000 - 55.000 EUR, ab 2026-12-22, Ref 10001-1004114231-S, 2020-2024, 12 345 euros, 1,5 años";
    expect(redactContacts(text)).toBe(text);
  });
});

describe("linksToText", () => {
  it("keeps an anchor's address next to its text", () => {
    expect(linksToText('Ver <a href="https://example.org/job/1" rel="nofollow">la oferta</a> hoy')).toBe("Ver la oferta (https://example.org/job/1) hoy");
  });

  it("does not repeat an address the text already shows, and leaves anchors without href as plain text", () => {
    expect(linksToText('<a href="https://example.org/x">https://example.org/x</a> <a name="n">ancla</a>')).toBe("https://example.org/x <a name=\"n\">ancla</a>");
  });
});

describe("redactContacts when a number is glued to punctuation", () => {
  it("catches a number written right after a period, a comma or a slash", () => {
    expect(redactContacts("Tel.612345678")).toBe("Tel.[redacted]");
    expect(redactContacts("contacto,612345678")).toBe("contacto,[redacted]");
    expect(redactContacts("Tlf.+49 30 1234567")).toBe("Tlf.[redacted]");
    expect(redactContacts("612 345 678 / 698 765 432")).toBe("[redacted] / [redacted]");
    expect(redactContacts("llame/612345678")).toBe("llame/[redacted]");
  });

  it("leaves salaries, decimals, dates and long thousands-separated figures alone", () => {
    const text = "30.000 €, 1,5 años, 2026-12-22, 1.600.000.000 euros, 45.000,50";
    expect(redactContacts(text)).toBe(text);
  });
});

describe("redactContacts and dotted figures", () => {
  it("redacts any nine dotted digits starting 6-9, a round figure included: a leaked phone costs more than a hidden amount", () => {
    expect(redactContacts("Tel. 699.000.000")).toBe("Tel. [redacted]");
    expect(redactContacts("facturación de 600.000.000 euros")).toBe("facturación de [redacted] euros");
    expect(redactContacts("Llama al 612.345.678 hoy")).toBe("Llama al [redacted] hoy");
    expect(redactContacts("Llama al 600 000 000")).toBe("Llama al [redacted]");
  });
});

describe("htmlToText after linksToText", () => {
  it("decodes anchor text once: an escaped tag stays literal text", () => {
    expect(htmlToText(linksToText('<a href="https://example.org/x?a=1&amp;b=2">&lt;b&gt;bold&lt;/b&gt;</a>'))).toBe("<b>bold</b> (https://example.org/x?a=1&b=2)");
  });
});

describe("htmlToParagraphs", () => {
  it("keeps paragraphs, headings, list items and breaks as lines and treats raw newlines as spaces", () => {
    const html = "<div>Cocinero/a\nde partida<p></p>Ciudad: Valdivia\n<p></p><h1><b>QUÉ HARÁS\n</b></h1><ul><li>Cocinar&nbsp;platos</li><li>Limpiar<br>la cocina</li></ul><p>Fin</p></div>";
    expect(htmlToParagraphs(html)).toBe("Cocinero/a de partida\n\nCiudad: Valdivia\n\nQUÉ HARÁS\n\n- Cocinar platos\n- Limpiar\nla cocina\n\nFin");
  });

  it("decodes entities once, drops scripts and styles and never leaves more than one blank line", () => {
    expect(htmlToParagraphs("<p>a</p><p></p><p></p><p>&lt;b&gt;</p><script>x()</script><style>p{}</style>")).toBe("a\n\n<b>");
  });

  it("is empty for markup with no text", () => {
    expect(htmlToParagraphs("<div><p></p><br></div>")).toBe("");
  });
});
