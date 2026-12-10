import { describe, expect, it } from "vitest";
import { makePdf, placedContent, receiptPieces } from "./__fixtures__/pdf.js";
import { extractPdfLines } from "./pdf.js";
import { parseAmount, parseTicket } from "./ticket.js";

/** The synthetic ticket from the issue: made-up store, items, card and numbers. */
const TICKET: (string | readonly [string, string])[] = [
  "C/Example, S/N. Santander",
  "SEMARK AC GROUP S.A.",
  "C.I.F. A39050349",
  ["Nº CLIENTE", "1234567"],
  ["PLATANO DE CANARIAS IGP", "2,18"],
  ["MAIZ FRESCO 240 GRS", "1,99"],
  ["QUESO CURADO 1,2 KG", "7,60"],
  ["TOTAL", "11,77€"],
  "B.Imp.   9,80        IVA   4,00%      0,39",
  "         2,35             10,00%      0,23",
  "Tarjeta: ************0000 Aut: 000000(0)   11,77",
  " ================== CLUB DE CLIENTES ==================",
  "PUNTOS conseguidos ahora:              9",
  "PUNTOS acumulados 05/12/2026:        772",
  "Ejemplo de promocion 10% de descuento en tu proxima compra",
  "FACTURA SIMPLIFICADA Nº: TPV000000001",
  "09/12/2026 11:07 Caja: 3 Operación: 16 Cajero/a: 2",
];

const asLines = (ticket: typeof TICKET) => extractPdfLines(makePdf([placedContent(receiptPieces(ticket))]));

describe("parseTicket on the synthetic ticket, through a real PDF", () => {
  const ticket = parseTicket(asLines(TICKET));

  it("reads the item lines with the exact prices", () => {
    expect(ticket.lines).toEqual([
      { description: "PLATANO DE CANARIAS IGP", priceEur: 2.18 },
      { description: "MAIZ FRESCO 240 GRS", priceEur: 1.99 },
      { description: "QUESO CURADO 1,2 KG", priceEur: 7.6 },
    ]);
    expect(ticket.unparsedLines).toEqual([]);
    expect(ticket.linesSumEur).toBe(11.77);
    expect(ticket.totalEur).toBe(11.77);
    expect(ticket.warnings).toEqual([]);
  });

  it("reads the VAT breakdown, with the continuation row that has no label", () => {
    expect(ticket.vat).toEqual([
      { baseEur: 9.8, ratePercent: 4, vatEur: 0.39 },
      { baseEur: 2.35, ratePercent: 10, vatEur: 0.23 },
    ]);
  });

  it("reads the points, the stamp and the invoice number", () => {
    expect(ticket).toMatchObject({
      pointsEarned: 9,
      pointsAccumulated: 772,
      pointsAsOf: "2026-12-05",
      invoiceNumber: "TPV000000001",
      date: "2026-12-09",
      time: "11:07",
      register: 3,
      operation: 16,
    });
    expect(ticket.header).toEqual(["C/Example, S/N. Santander", "SEMARK AC GROUP S.A.", "C.I.F. A39050349"]);
  });

  it("never returns the payment-card line, the customer number or the cashier, anywhere in the result", () => {
    const json = JSON.stringify(ticket);
    expect(json).not.toMatch(/Tarjeta|\*{4}|0000 Aut|1234567|Cajero/i);
  });

  it("does not return the promotional text, and says so", () => {
    expect(JSON.stringify(ticket.lines)).not.toMatch(/promocion/);
    expect(ticket.note).toMatch(/promotional text/);
  });
});

describe("parseTicket on shapes that were not observed", () => {
  it("keeps a line without a price as raw text with a note, and warns that the lines do not add up", () => {
    const ticket = parseTicket(
      asLines([
        "C.I.F. A00000000",
        ["PLATANO DE CANARIAS", "2,18"],
        "0,456 kg x 3,20 EUR/kg",
        ["TOTAL", "3,64€"],
      ]),
    );
    expect(ticket.lines).toHaveLength(1);
    expect(ticket.unparsedLines).toEqual([{ text: "0,456 kg x 3,20 EUR/kg", note: expect.stringMatching(/No price/) }]);
    expect(ticket.warnings.join(" ")).toMatch(/add up to 2\.18 EUR but the ticket total is 3\.64 EUR/);
    expect(ticket.warnings.join(" ")).toMatch(/1 line\(s\)/);
  });

  it("reads a multi-unit line as an item whose description keeps the multiplication", () => {
    const ticket = parseTicket(asLines(["C.I.F. A00000000", ["2 x 1,99 AGUA 1,5 L", "3,98"], ["TOTAL", "3,98€"]]));
    expect(ticket.lines).toEqual([{ description: "2 x 1,99 AGUA 1,5 L", priceEur: 3.98 }]);
    expect(ticket.warnings).toEqual([]);
  });

  it("reads a discount as a negative line, and a thousands separator", () => {
    const ticket = parseTicket(asLines(["C.I.F. A00000000", ["TV EJEMPLO", "1.234,50"], ["DTO CUPON", "-4,50"], ["TOTAL", "1.230,00€"]]));
    expect(ticket.lines.map((line) => line.priceEur)).toEqual([1234.5, -4.5]);
    expect(ticket.totalEur).toBe(1230);
    expect(ticket.warnings).toEqual([]);
  });

  it("copes with no CIF line: the whole text is the item region and nothing is the header", () => {
    const ticket = parseTicket(["PAN  0,85", "TOTAL  0,85€"]);
    expect(ticket.header).toEqual([]);
    expect(ticket.lines).toEqual([{ description: "PAN", priceEur: 0.85 }]);
  });

  it("without a TOTAL line, ends the items at the VAT table and warns", () => {
    const ticket = parseTicket(["C.I.F. A00000000", "PAN  0,85", "B.Imp. 0,82 IVA 4,00% 0,03"]);
    expect(ticket.totalEur).toBeNull();
    expect(ticket.lines).toHaveLength(1);
    expect(ticket.vat).toHaveLength(1);
    expect(ticket.warnings).toContain("No TOTAL line was found.");
  });

  it("leaves the points and the stamp empty when the ticket has none", () => {
    expect(parseTicket(["C.I.F. A00000000", "PAN  0,85", "TOTAL  0,85€"])).toMatchObject({
      pointsEarned: null,
      pointsAccumulated: null,
      pointsAsOf: null,
      date: null,
      time: null,
      invoiceNumber: null,
    });
  });

  it("reports upstream_changed when the text is not a ticket at all", () => {
    expect(() => parseTicket(["hello", "world"])).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => parseTicket([])).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("the customer number is never returned, wherever its line is", () => {
  const where: [string, string[]][] = [
    ["above the CIF line", ["Nº CLIENTE  1234567", "C.I.F. A00000000", "PAN  0,85", "TOTAL  0,85€"]],
    ["below the CIF line", ["C.I.F. A00000000", "Nº CLIENTE  1234567", "PAN  0,85", "TOTAL  0,85€"]],
    ["among the items", ["C.I.F. A00000000", "PAN  0,85", "Nº CLIENTE  1234567", "LECHE  1,10", "TOTAL  1,95€"]],
    ["after the total", ["C.I.F. A00000000", "PAN  0,85", "TOTAL  0,85€", "Nº CLIENTE  1234567"]],
    ["with no CIF line at all", ["Nº CLIENTE 1234567", "PAN  0,85", "TOTAL  0,85€"]],
  ];

  it.each(where)("%s", (_name, lines) => {
    const ticket = parseTicket(lines);
    expect(JSON.stringify(ticket)).not.toContain("1234567");
    expect(JSON.stringify(ticket)).not.toMatch(/CLIENTE/);
    expect(ticket.unparsedLines).toEqual([]);
  });

  it.each(["N° CLIENTE 1234567", "Nº. CLIENTE: 1234567", "N CLIENTE 1234567", "NUM. CLIENTE 1234567", "Número de cliente 1234567", "nº cliente 1234567"])(
    "in the variant %j",
    (line) => {
      const ticket = parseTicket(["C.I.F. A00000000", line, "PAN  0,85", "TOTAL  0,85€"]);
      expect(JSON.stringify(ticket)).not.toContain("1234567");
      expect(ticket.lines).toHaveLength(1);
    },
  );

  it("does not swallow the club block, whose line starts with CLUB DE CLIENTES", () => {
    const ticket = parseTicket(["C.I.F. A00000000", "PAN  0,85", "TOTAL  0,85€", "== CLUB DE CLIENTES ==", "PUNTOS conseguidos ahora: 9"]);
    expect(ticket.pointsEarned).toBe(9);
  });
});

describe("parseAmount", () => {
  it.each([
    ["12,77", 12.77],
    ["12,77€", 12.77],
    ["1.234,56", 1234.56],
    ["-0,50", -0.5],
    ["0,50-", -0.5],
  ])("%s is %f", (text, value) => {
    expect(parseAmount(text)).toBe(value);
  });
});
