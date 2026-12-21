import { describe, expect, it } from "vitest";
import { collapseWhitespace, decodeEntities, htmlToText, redactContacts } from "./text.js";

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
