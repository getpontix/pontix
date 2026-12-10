import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./ids.js";

/**
 * A Club Lupa ticket from the text lines of its PDF (see `pdf.ts`).
 *
 * The layout this reads, from the one ticket shape observed:
 *
 *   store and company lines, `C.I.F. ...`, `Nº CLIENTE ...`
 *   one line per item, ending in its price
 *   `TOTAL  12,77€`, the VAT table, the payment-card line
 *   the club block (`PUNTOS conseguidos ahora`, `PUNTOS acumulados dd/mm/yyyy`)
 *   `FACTURA SIMPLIFICADA Nº: ...` and `dd/mm/yyyy hh:mm Caja: n Operación: n`
 *
 * Weighed items and multi-unit lines were not observed, so anything between the
 * header and the total that does not end in a price is kept as raw text with a
 * note and never dropped. Two things are deliberately never returned: the
 * payment-card line (it holds a masked card number) and the customer number.
 */

export interface TicketLine {
  readonly description: string;
  readonly priceEur: number;
}

export interface VatRow {
  readonly baseEur: number;
  readonly ratePercent: number;
  readonly vatEur: number;
}

export interface Ticket {
  /** The lines above the items: the store's address and the company. */
  readonly header: string[];
  readonly lines: TicketLine[];
  /** Lines between the header and the total that did not look like an item, as printed. */
  readonly unparsedLines: { readonly text: string; readonly note: string }[];
  readonly totalEur: number | null;
  readonly linesSumEur: number;
  readonly vat: VatRow[];
  readonly pointsEarned: number | null;
  readonly pointsAccumulated: number | null;
  /** The date the accumulated points are as of, `YYYY-MM-DD`. */
  readonly pointsAsOf: string | null;
  readonly invoiceNumber: string | null;
  /** `YYYY-MM-DD` and `HH:MM`, as printed on the ticket. */
  readonly date: string | null;
  readonly time: string | null;
  readonly register: number | null;
  readonly operation: number | null;
  readonly warnings: string[];
  readonly note: string;
}

const NOTE =
  "Read from the ticket's PDF text. The payment-card line and the customer number are never returned, " +
  "and the promotional text under the club block is not either.";

const AMOUNT = String.raw`-?\d{1,3}(?:\.\d{3})*,\d{2}-?|-?\d+,\d{2}-?`;
const ITEM = new RegExp(String.raw`^(.*?\S)\s+(${AMOUNT})\s*€?$`);
const TOTAL = new RegExp(String.raw`^TOTAL\b\s*:?\s*(${AMOUNT})\s*€?`, "i");
const VAT_ROW = /(?:B\.?\s?Imp\.?\s+)?(\d[\d.]*,\d{2})\s+(?:IVA\s+)?(\d{1,2}(?:,\d{1,2})?)\s*%\s+(\d[\d.]*,\d{2})/i;
const CARD_LINE = /Tarjeta\s*:|\*{4,}\s*\d{2,4}/i;
const CIF = /\bC\.?\s?I\.?\s?F\.?\b/i;
const CUSTOMER = /^(?:N[º°o.]{0,2}|N[UÚ]M(?:ERO)?\.?)\s*(?:DE\s+)?CLIENTE\b/i;
const CLUB = /CLUB\s+DE\s+CLIENTES/i;
const POINTS_NOW = /PUNTOS\s+conseguidos\s+ahora\s*:?\s*(\d+)/i;
const POINTS_TOTAL = /PUNTOS\s+acumulados\s*(?:(\d{2})\/(\d{2})\/(\d{4}))?\s*:?\s*(\d+)/i;
const INVOICE = /FACTURA\s+SIMPLIFICADA\s*N[º°o.]?\s*:?\s*(\S+)/i;
const STAMP = /(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})\s+Caja\s*:?\s*(\d+)\s+Operaci[oó]n\s*:?\s*(\d+)/i;

/** `1.234,56`, `12,77`, `-0,50` or `0,50-` as euros. */
export function parseAmount(value: string): number {
  const negative = value.startsWith("-") || value.endsWith("-");
  const digits = value.replace(/[-€\s]/g, "").replace(/\./g, "").replace(",", ".");
  const amount = Number(digits);
  return negative ? -amount : amount;
}

const cents = (value: number): number => Math.round(value * 100) / 100;

/** The line, with each run of spaces one space: the PDF reader separates pieces by two. */
const squash = (line: string): string => line.replace(/\s+/g, " ").trim();

export function parseTicket(rawLines: readonly string[]): Ticket {
  // The payment-card line and the customer number are dropped before anything reads
  // them, wherever they sit: above the CIF, below it, or among the items.
  const lines = rawLines.map(squash).filter((line) => line !== "" && !CARD_LINE.test(line) && !CUSTOMER.test(line));

  const cif = lines.findIndex((line) => CIF.test(line));
  const start = cif === -1 ? 0 : cif + 1;
  const header = cif === -1 ? [] : lines.slice(0, cif + 1);

  const total = lines.findIndex((line, index) => index >= start && TOTAL.test(line));
  const club = lines.findIndex((line) => CLUB.test(line));
  // Without a TOTAL line, the items end where the VAT table or the club block begins.
  const vatRow = lines.findIndex((line, index) => index >= start && VAT_ROW.test(line));
  const endOfItems =
    total !== -1 ? total : [vatRow, club].filter((index) => index >= start).reduce((a, b) => Math.min(a, b), lines.length);

  const items: TicketLine[] = [];
  const unparsedLines: Ticket["unparsedLines"] = [];
  for (const line of lines.slice(start, endOfItems)) {
    const match = ITEM.exec(line);
    if (match === null) {
      unparsedLines.push({ text: line, note: "No price at the end of the line, so it was not read as an item" });
    } else {
      items.push({ description: match[1] as string, priceEur: parseAmount(match[2] as string) });
    }
  }

  const totalMatch = total === -1 ? null : TOTAL.exec(lines[total] as string);
  const totalEur = totalMatch === null ? null : parseAmount(totalMatch[1] as string);

  const afterTotal = lines.slice(total === -1 ? endOfItems : total + 1, club === -1 ? lines.length : club);
  const vat: VatRow[] = afterTotal.flatMap((line) => {
    const match = VAT_ROW.exec(line);
    if (match === null) return [];
    return [{ baseEur: parseAmount(match[1] as string), ratePercent: Number((match[2] as string).replace(",", ".")), vatEur: parseAmount(match[3] as string) }];
  });

  let pointsEarned: number | null = null;
  let pointsAccumulated: number | null = null;
  let pointsAsOf: string | null = null;
  let invoiceNumber: string | null = null;
  let stamp: RegExpExecArray | null = null;
  for (const line of lines) {
    const now = POINTS_NOW.exec(line);
    if (now !== null) pointsEarned = Number(now[1]);
    const accumulated = POINTS_TOTAL.exec(line);
    if (accumulated !== null) {
      pointsAccumulated = Number(accumulated[4]);
      if (accumulated[1] !== undefined) pointsAsOf = `${accumulated[3]}-${accumulated[2]}-${accumulated[1]}`;
    }
    invoiceNumber ??= INVOICE.exec(line)?.[1] ?? null;
    stamp ??= STAMP.exec(line);
  }

  if (totalEur === null && items.length === 0) {
    throw new PontixError("upstream_changed", "The ticket PDF's text has no total and no item lines this connector can read", {
      adapterId: ADAPTER_ID,
    });
  }

  const linesSumEur = cents(items.reduce((sum, item) => sum + item.priceEur, 0));
  const warnings: string[] = [];
  if (totalEur === null) warnings.push("No TOTAL line was found.");
  else if (Math.abs(linesSumEur - totalEur) > 0.011) {
    warnings.push(
      `The item lines add up to ${linesSumEur.toFixed(2)} EUR but the ticket total is ${totalEur.toFixed(2)} EUR: ` +
        `some lines may not have been read as items (see unparsedLines).`,
    );
  }
  if (unparsedLines.length > 0) warnings.push(`${unparsedLines.length} line(s) between the header and the total were not read as items.`);

  return {
    header,
    lines: items,
    unparsedLines,
    totalEur,
    linesSumEur,
    vat,
    pointsEarned,
    pointsAccumulated,
    pointsAsOf,
    invoiceNumber,
    date: stamp === null ? null : `${stamp[3]}-${stamp[2]}-${stamp[1]}`,
    time: stamp === null ? null : `${stamp[4]}:${stamp[5]}`,
    register: stamp === null ? null : Number(stamp[6]),
    operation: stamp === null ? null : Number(stamp[7]),
    warnings,
    note: NOTE,
  };
}
