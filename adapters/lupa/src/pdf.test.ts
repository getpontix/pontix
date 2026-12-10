import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { makePdf, pdfString, placedContent, receiptPieces } from "./__fixtures__/pdf.js";
import { extractPdfLines, MAX_PDF_BYTES } from "./pdf.js";

const refused = (reason: RegExp) => expect.objectContaining({ code: "upstream_changed", message: expect.stringMatching(reason) });

describe("extractPdfLines", () => {
  it("reads a real FlateDecode PDF into lines, top to bottom, with a line's pieces left to right", () => {
    const content = placedContent(receiptPieces(["Tienda Ejemplo", ["PLATANO DE CANARIAS IGP", "2,18"], ["MAIZ FRESCO 240 GRS", "1,99"], ["TOTAL", "4,17€"]]));
    const lines = extractPdfLines(makePdf([content]));
    expect(lines).toEqual(["Tienda Ejemplo", "PLATANO DE CANARIAS IGP  2,18", "MAIZ FRESCO 240 GRS  1,99", "TOTAL  4,17€"]);
  });

  it("reads an uncompressed content stream too", () => {
    const lines = extractPdfLines(makePdf([placedContent([{ x: 10, y: 700, text: "Hola" }])], { compress: false }));
    expect(lines).toEqual(["Hola"]);
  });

  it("decodes WinAnsi bytes (º, ñ, €) and string escapes (parentheses, backslash, octal, hex)", () => {
    const content = [
      "BT /F1 9 Tf",
      `1 0 0 1 10 700 Tm ${pdfString("Nº CLIENTE ñandú 12,77€")} Tj`,
      "1 0 0 1 10 688 Tm (a \\(b\\) \\\\ \\101\\102 (nested) c) Tj",
      "1 0 0 1 10 676 Tm <48656C6C6F> Tj",
      "ET",
    ].join("\n");
    expect(extractPdfLines(makePdf([content]))).toEqual(["Nº CLIENTE ñandú 12,77€", "a (b) \\ AB (nested) c", "Hello"]);
  });

  it("follows Td, TD, T* and the ' operator for the next line", () => {
    const content = ["BT /F1 9 Tf 14 TL", "20 700 Td (one) Tj", "0 -14 Td (two) Tj", "T* (three) Tj", "(four) '", "0 -14 TD (five) Tj", "ET"].join("\n");
    expect(extractPdfLines(makePdf([content]))).toEqual(["one", "two", "three", "four", "five"]);
  });

  it("joins the strings of a TJ and turns a large negative adjustment into a space", () => {
    const content = "BT /F1 9 Tf 1 0 0 1 10 700 Tm [(PUN) -20 (TOS) -500 (ahora)] TJ ET";
    expect(extractPdfLines(makePdf([content]))).toEqual(["PUNTOS ahora"]);
  });

  it("keeps consecutive shows without a move in between as one run", () => {
    const content = "BT /F1 9 Tf 1 0 0 1 10 700 Tm (abc) Tj (def) Tj ET";
    expect(extractPdfLines(makePdf([content]))).toEqual(["abcdef"]);
  });

  it("puts pieces a point or two apart on one line, and pieces further apart on two", () => {
    const content = placedContent([
      { x: 20, y: 700, text: "left" },
      { x: 200, y: 699, text: "right" },
      { x: 20, y: 650, text: "below" },
    ]);
    expect(extractPdfLines(makePdf([content]))).toEqual(["left  right", "below"]);
  });

  it("applies a cm translation, so a page drawn under one is still ordered", () => {
    const content = "q 1 0 0 1 0 -100 cm BT /F1 9 Tf 1 0 0 1 10 700 Tm (low) Tj ET Q BT /F1 9 Tf 1 0 0 1 10 650 Tm (mid) Tj ET";
    // The first is drawn at 600, the second at 650.
    expect(extractPdfLines(makePdf([content]))).toEqual(["mid", "low"]);
  });

  it("keeps pages apart: two pieces at the same height on different pages are two lines", () => {
    const pages = [placedContent([{ x: 10, y: 700, text: "page one" }]), placedContent([{ x: 10, y: 700, text: "page two" }])];
    expect(extractPdfLines(makePdf(pages))).toEqual(["page one", "page two"]);
  });

  it("does not trust a declared length that is wrong", () => {
    const lines = extractPdfLines(makePdf([placedContent([{ x: 10, y: 700, text: "still read" }])], { wrongLength: true }));
    expect(lines).toEqual(["still read"]);
  });

  it("ignores blank pieces and comments in the content", () => {
    const content = "% a comment\nBT /F1 9 Tf 1 0 0 1 10 700 Tm (   ) Tj 1 0 0 1 10 680 Tm (kept) Tj ET";
    expect(extractPdfLines(makePdf([content]))).toEqual(["kept"]);
  });
});

describe("what it refuses", () => {
  const ok = placedContent([{ x: 10, y: 700, text: "x" }]);

  it("a file that is not a PDF", () => {
    expect(() => extractPdfLines(Buffer.from("<html>nope</html>"))).toThrowError(refused(/not a PDF/));
  });

  it("a file over the size cap, before reading it", () => {
    expect(() => extractPdfLines(Buffer.alloc(MAX_PDF_BYTES + 1, 0x20))).toThrowError(refused(/larger than/));
  });

  it("an encrypted PDF", () => {
    expect(() => extractPdfLines(makePdf([ok], { trailer: "/Encrypt 9 0 R" }))).toThrowError(refused(/encrypted/));
  });

  it("fonts that need a ToUnicode table (Type0 / Identity-H), saying so", () => {
    const type0 = "/Type /Font /Subtype /Type0 /BaseFont /Example /Encoding /Identity-H";
    expect(() => extractPdfLines(makePdf([ok], { font: type0 }))).toThrowError(refused(/Type0 \/ Identity-H/));
    const identity = "/Type /Font /Subtype /TrueType /BaseFont /Example /Encoding /Identity-H";
    expect(() => extractPdfLines(makePdf([ok], { font: identity }))).toThrowError(refused(/Identity-H/));
  });

  it("a content filter other than FlateDecode", () => {
    expect(() => extractPdfLines(makePdf([ok], { compress: false, filter: "/Filter /ASCII85Decode" }))).toThrowError(
      refused(/ASCII85Decode.*only FlateDecode/),
    );
    expect(() => extractPdfLines(makePdf([ok], { compress: false, filter: "/Filter [/ASCIIHexDecode /FlateDecode]" }))).toThrowError(
      refused(/only FlateDecode/),
    );
  });

  it("a stream that does not inflate", () => {
    const broken = makePdf([ok], { compress: false, filter: "/Filter /FlateDecode" });
    expect(() => extractPdfLines(broken)).toThrowError(refused(/could not be inflated/));
  });

  it("a stream that inflates past the cap", () => {
    const bomb = deflateSync(Buffer.alloc(5 * 1024 * 1024, 0x20));
    expect(bomb.length).toBeLessThan(MAX_PDF_BYTES);
    const pdf = makePdf([ok], { compress: false, filter: "/Filter /FlateDecode" });
    const text = pdf.toString("latin1");
    // Swap the stream's data for the bomb, keeping the file otherwise intact.
    const swapped = Buffer.concat([
      Buffer.from(text.slice(0, text.indexOf("stream\n") + 7), "latin1"),
      bomb,
      Buffer.from("\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1"),
    ]);
    expect(() => extractPdfLines(swapped)).toThrowError(refused(/could not be inflated/));
  });

  it("a PDF with no pages, and an object that is never closed", () => {
    expect(() => extractPdfLines(Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF"))).toThrowError(refused(/no pages/));
    expect(() => extractPdfLines(Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\n%%EOF"))).toThrowError(refused(/not closed/));
  });

  it("more pages than a ticket has", () => {
    expect(() => extractPdfLines(makePdf(Array.from({ length: 11 }, () => ok)))).toThrowError(refused(/more than 10 pages/));
  });
});
