import { deflateSync } from "node:zlib";

/**
 * A real, minimal PDF built for the tests: classic cross-reference table,
 * FlateDecode content streams, a simple WinAnsi font. Nothing in it is real
 * data. It exists because the reader has to be proved against bytes that are
 * actually a PDF, not against a mock of its own helpers.
 */

export interface PdfOptions {
  /** Deflate the content streams (the default), or leave them as plain text. */
  readonly compress?: boolean;
  /** The font object's dictionary body. */
  readonly font?: string;
  /** Extra trailer entries, such as `/Encrypt 9 0 R`. */
  readonly trailer?: string;
  /** Replace the stream filter entry. */
  readonly filter?: string;
  /** Declare a `/Length` that is wrong, to prove the reader does not trust it. */
  readonly wrongLength?: boolean;
}

/** A text string as PDF literal-string source: parentheses and backslashes escaped, bytes above 127 as octal. */
export function pdfString(text: string): string {
  const cp1252: Record<string, number> = { "€": 0x80 };
  let out = "";
  for (const char of text) {
    const code = cp1252[char] ?? char.charCodeAt(0);
    if (char === "(" || char === ")" || char === "\\") out += `\\${char}`;
    else if (code > 127) out += `\\${code.toString(8).padStart(3, "0")}`;
    else out += char;
  }
  return `(${out})`;
}

export interface Placed {
  readonly x: number;
  readonly y: number;
  readonly text: string;
}

/** One `Tm` + `Tj` per piece, which is how a till printer's library lays a receipt out. */
export function placedContent(pieces: readonly Placed[]): string {
  const body = pieces.map((piece) => `1 0 0 1 ${piece.x} ${piece.y} Tm ${pdfString(piece.text)} Tj`).join("\n");
  return `BT\n/F1 9 Tf\n${body}\nET`;
}

/**
 * Receipt lines as pieces: a line with a price in its last column is two pieces
 * (description left, price right), everything else is one. Lines are placed top
 * to bottom, and the pieces are returned in reverse so the reader has to sort them.
 */
export function receiptPieces(lines: readonly (string | readonly [string, string])[], top = 800): Placed[] {
  const pieces = lines.flatMap((line, index): Placed[] => {
    const y = top - index * 12;
    return typeof line === "string"
      ? [{ x: 20, y, text: line }]
      : [
          { x: 20, y, text: line[0] },
          { x: 300, y, text: line[1] },
        ];
  });
  return pieces.reverse();
}

export function makePdf(pages: readonly string[], options: PdfOptions = {}): Buffer {
  const { compress = true, font = "/Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding" } = options;
  const objects: Buffer[] = [];
  const add = (body: string | Buffer): number => {
    objects.push(Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1"));
    return objects.length;
  };

  // 1 catalog, 2 pages, 3 font, then a page and its contents for each page.
  add("<< /Type /Catalog /Pages 2 0 R >>");
  const kids = pages.map((_, index) => `${4 + index * 2} 0 R`).join(" ");
  add(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  add(`<< ${font} >>`);
  pages.forEach((content, index) => {
    const contents = 5 + index * 2;
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contents} 0 R >>`);
    const data = compress ? deflateSync(Buffer.from(content, "latin1")) : Buffer.from(content, "latin1");
    const filter = options.filter ?? (compress ? "/Filter /FlateDecode" : "");
    const length = options.wrongLength === true ? data.length + 7 : data.length;
    add(Buffer.concat([Buffer.from(`<< ${filter} /Length ${length} >>\nstream\n`, "latin1"), data, Buffer.from("\nendstream", "latin1")]));
  });

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  const offsets: number[] = [];
  let at = chunks[0]?.length ?? 0;
  objects.forEach((body, index) => {
    offsets.push(at);
    const chunk = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`, "latin1"), body, Buffer.from("\nendobj\n", "latin1")]);
    chunks.push(chunk);
    at += chunk.length;
  });
  const xref =
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  chunks.push(
    Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${options.trailer ?? ""} >>\nstartxref\n${at}\n%%EOF\n`, "latin1"),
  );
  return Buffer.concat(chunks);
}
