import { inflateSync } from "node:zlib";
import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./ids.js";

/**
 * A minimal PDF text reader, because Club Lupa serves a ticket as a PDF and an
 * adapter may depend on nothing but `@pontix/core`. `node:zlib` is part of Node,
 * not a dependency, and does the only hard part (FlateDecode).
 *
 * What it reads is what a till receipt is: a classic, unencrypted PDF (the
 * ticket was produced by iTextSharp 4.1.6) whose pages are drawn with simple
 * fonts. It finds the objects, inflates each page's content streams and
 * collects the text the `Tj`, `TJ`, `'` and `"` operators show, with the
 * position `Tm`, `Td`, `TD` and `T*` give it, then groups the pieces into lines
 * by their vertical position.
 *
 * What it refuses, with an error that names the reason, rather than guessing:
 * a file over the size cap, a file that is not a PDF, an encrypted one, content
 * stored in a filter other than FlateDecode, and fonts that map codes to text
 * through a table (Type0 / Identity-H), which needs a ToUnicode reader this does
 * not have. Every inflated stream is capped, so a hostile file cannot grow into
 * the operator's memory.
 *
 * Not tracked, and so not exact: glyph widths. Pieces on one line are joined
 * by two spaces, which is enough to tell a description from the price at its
 * end, but it is not the page's spacing.
 */

/** A one-page ticket is a few KiB; this leaves room and still stops a file that is not one. */
export const MAX_PDF_BYTES = 2 * 1024 * 1024;
const MAX_STREAM_BYTES = 4 * 1024 * 1024;
const MAX_PAGES = 10;
/** Two pieces whose baselines differ by no more than this many points are on one line. */
const LINE_TOLERANCE = 2;
/** A `TJ` adjustment more negative than this (thousandths of an em) is a word space. */
const SPACE_ADJUSTMENT = -200;

function unreadable(reason: string): PontixError {
  return new PontixError("upstream_changed", `The ticket PDF cannot be read by this connector: ${reason}`, {
    adapterId: ADAPTER_ID,
  });
}

interface PdfObject {
  readonly dict: string;
  readonly data: Buffer | undefined;
}

/** `/Length 123`, but not `/Length 7 0 R` (a reference), whose value is somewhere else. */
function directLength(dict: string): number | undefined {
  const match = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
  return match === null ? undefined : Number(match[1]);
}

function readObjects(pdf: Buffer): Map<number, PdfObject> {
  // Latin-1 maps every byte to one character, so an index in the string is an index in the buffer.
  const src = pdf.toString("latin1");
  const objects = new Map<number, PdfObject>();
  const header = /(\d+)\s+(\d+)\s+obj\b/g;

  for (let found = header.exec(src); found !== null; found = header.exec(src)) {
    const bodyStart = found.index + found[0].length;
    const endObj = src.indexOf("endobj", bodyStart);
    const streamKeyword = /stream(\r\n|\n|\r)/g;
    streamKeyword.lastIndex = bodyStart;
    const stream = streamKeyword.exec(src);

    if (stream === null || (endObj !== -1 && stream.index > endObj)) {
      if (endObj === -1) throw unreadable("an object is not closed");
      objects.set(Number(found[1]), { dict: src.slice(bodyStart, endObj), data: undefined });
      header.lastIndex = endObj + 6;
      continue;
    }

    const dict = src.slice(bodyStart, stream.index);
    const dataStart = stream.index + stream[0].length;
    const declared = directLength(dict);
    let dataEnd = declared === undefined ? -1 : dataStart + declared;
    // A declared length is trusted only when `endstream` really follows it.
    if (dataEnd === -1 || !/^\s*endstream/.test(src.slice(dataEnd, dataEnd + 12))) {
      dataEnd = src.indexOf("endstream", dataStart);
      if (dataEnd === -1) throw unreadable("a stream is not closed");
      if (src.startsWith("\r\n", dataEnd - 2)) dataEnd -= 2;
      else if (src[dataEnd - 1] === "\n" || src[dataEnd - 1] === "\r") dataEnd -= 1;
    }
    objects.set(Number(found[1]), { dict, data: pdf.subarray(dataStart, dataEnd) });
    header.lastIndex = dataEnd;
  }
  return objects;
}

function decodeStream(object: PdfObject): Buffer {
  const data = object.data ?? Buffer.alloc(0);
  const filters = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(object.dict)?.[1];
  if (filters === undefined) return data;
  const names = filters.match(/\/\w+/g) ?? [];
  if (names.length !== 1 || (names[0] !== "/FlateDecode" && names[0] !== "/Fl")) {
    throw unreadable(`a content stream uses the filter ${names.join(" ") || filters}, and only FlateDecode is supported`);
  }
  try {
    return inflateSync(data, { maxOutputLength: MAX_STREAM_BYTES });
  } catch (cause) {
    throw new PontixError("upstream_changed", "A content stream in the ticket PDF could not be inflated", {
      adapterId: ADAPTER_ID,
      cause,
    });
  }
}

/** The content of each page (its streams joined), in the order the pages appear in the file. */
function pageContents(objects: Map<number, PdfObject>): Buffer[] {
  const out: Buffer[] = [];
  let pages = 0;
  for (const object of objects.values()) {
    if (!/\/Type\s*\/Page(?![A-Za-z])/.test(object.dict)) continue;
    pages += 1;
    if (pages > MAX_PAGES) throw unreadable(`it has more than ${MAX_PAGES} pages`);

    const contents = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(object.dict)?.[1];
    if (contents === undefined) continue;
    const streams: Buffer[] = [];
    for (const ref of contents.matchAll(/(\d+)\s+\d+\s+R/g)) {
      const target = objects.get(Number(ref[1]));
      if (target?.data !== undefined) streams.push(decodeStream(target), Buffer.from("\n"));
    }
    out.push(Buffer.concat(streams));
  }
  if (pages === 0) throw unreadable("it has no pages");
  return out;
}

function assertSimpleFonts(objects: Map<number, PdfObject>): void {
  for (const object of objects.values()) {
    if (!/\/Type\s*\/Font(?![A-Za-z])/.test(object.dict)) continue;
    if (/\/Subtype\s*\/Type0/.test(object.dict) || /\/Encoding\s*\/Identity-[HV]/.test(object.dict)) {
      throw unreadable("its text uses a Type0 / Identity-H font, which needs a ToUnicode table this reader does not have");
    }
  }
}

// --- Content stream: tokens ------------------------------------------------

type Token = { readonly kind: "num"; readonly value: number } | { readonly kind: "str"; readonly value: string } | { readonly kind: "op"; readonly value: string } | { readonly kind: "open" } | { readonly kind: "close" };

const WHITESPACE = /[\s\0]/;
const DELIMITER = /[\s\0()<>[\]{}/%]/;

function* tokens(content: string): Generator<Token> {
  let at = 0;
  while (at < content.length) {
    const char = content.charAt(at);
    if (WHITESPACE.test(char)) {
      at += 1;
    } else if (char === "%") {
      while (at < content.length && content.charAt(at) !== "\n" && content.charAt(at) !== "\r") at += 1;
    } else if (char === "(") {
      let depth = 1;
      let out = "";
      at += 1;
      while (at < content.length && depth > 0) {
        const c = content.charAt(at);
        if (c === "\\") {
          const next = content.charAt(at + 1);
          const octal = /^[0-7]{1,3}/.exec(content.slice(at + 1, at + 4));
          if (octal !== null) {
            out += String.fromCharCode(parseInt(octal[0], 8) & 0xff);
            at += 1 + octal[0].length;
            continue;
          }
          const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
          if (next === "\r" || next === "\n") {
            // A backslash before a line break continues the string on the next line.
            at += next === "\r" && content.charAt(at + 2) === "\n" ? 3 : 2;
            continue;
          }
          out += escapes[next] ?? next;
          at += 2;
          continue;
        }
        if (c === "(") depth += 1;
        if (c === ")") depth -= 1;
        if (depth > 0) out += c;
        at += 1;
      }
      yield { kind: "str", value: out };
    } else if (char === "<" && content.charAt(at + 1) === "<") {
      at += 2;
    } else if (char === ">" && content.charAt(at + 1) === ">") {
      at += 2;
    } else if (char === "<") {
      const end = content.indexOf(">", at);
      if (end === -1) return;
      const hex = content.slice(at + 1, end).replace(/\s/g, "");
      const padded = hex.length % 2 === 0 ? hex : `${hex}0`;
      let out = "";
      for (let i = 0; i + 1 < padded.length; i += 2) out += String.fromCharCode(parseInt(padded.slice(i, i + 2), 16) & 0xff);
      yield { kind: "str", value: out };
      at = end + 1;
    } else if (char === "[") {
      yield { kind: "open" };
      at += 1;
    } else if (char === "]") {
      yield { kind: "close" };
      at += 1;
    } else if (char === "/") {
      at += 1;
      while (at < content.length && !DELIMITER.test(content.charAt(at))) at += 1;
    } else if (char === ")" || char === ">" || char === "{" || char === "}") {
      at += 1;
    } else {
      let end = at;
      while (end < content.length && !DELIMITER.test(content.charAt(end))) end += 1;
      const word = content.slice(at, end);
      at = end;
      if (/^[-+]?(\d+\.?\d*|\.\d+)$/.test(word)) {
        yield { kind: "num", value: Number(word) };
      } else {
        yield { kind: "op", value: word };
        if (word === "ID") {
          // Inline image data is binary: skip it up to its `EI`.
          const ei = /\sEI(?=\s|$)/.exec(content.slice(at));
          at = ei === null ? content.length : at + ei.index + ei[0].length;
        }
      }
    }
  }
}

// --- Content stream: text ---------------------------------------------------

/** The bytes 0x80 to 0x9f that Windows-1252 maps to something other than a control character. */
const CP1252: Record<number, string> = {
  0x80: "€", 0x82: "‚", 0x83: "ƒ", 0x84: "„", 0x85: "…", 0x86: "†", 0x87: "‡", 0x88: "ˆ", 0x89: "‰", 0x8a: "Š", 0x8b: "‹",
  0x8c: "Œ", 0x8e: "Ž", 0x91: "‘", 0x92: "’", 0x93: "“", 0x94: "”", 0x95: "•", 0x96: "–", 0x97: "—", 0x98: "˜", 0x99: "™",
  0x9a: "š", 0x9b: "›", 0x9c: "œ", 0x9e: "ž", 0x9f: "Ÿ",
};

/** A shown string's bytes as text: Windows-1252, which is what WinAnsiEncoding is. */
function decode(value: string): string {
  let out = "";
  for (const char of value) out += CP1252[char.charCodeAt(0)] ?? char;
  return out;
}

type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `a` applied first, then `b`: the order `cm` uses. */
function multiply(a: Matrix, b: Matrix): Matrix {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4],
    a[4] * b[1] + a[5] * b[3] + b[5],
  ];
}

interface Piece {
  readonly x: number;
  readonly y: number;
  text: string;
}

type Operand = number | string | (number | string)[];

function pieces(content: string): Piece[] {
  const out: Piece[] = [];
  let ctm: Matrix = IDENTITY;
  const saved: Matrix[] = [];
  let lineX = 0;
  let lineY = 0;
  let leading = 0;
  let current: Piece | undefined;
  let stack: Operand[] = [];
  let array: (number | string)[] | undefined;

  const move = (dx: number, dy: number): void => {
    lineX += dx;
    lineY += dy;
    current = undefined;
  };
  const show = (value: string): void => {
    if (current === undefined) {
      const [x, y] = [lineX * ctm[0] + lineY * ctm[2] + ctm[4], lineX * ctm[1] + lineY * ctm[3] + ctm[5]];
      current = { x, y, text: "" };
      out.push(current);
    }
    current.text += decode(value);
  };

  for (const token of tokens(content)) {
    if (token.kind === "open") {
      array = [];
    } else if (token.kind === "close") {
      if (array !== undefined) stack.push(array);
      array = undefined;
    } else if (token.kind !== "op") {
      (array ?? stack).push(token.value);
    } else {
      const numbers = stack.filter((operand): operand is number => typeof operand === "number");
      const last = stack.at(-1);
      switch (token.value) {
        case "q":
          saved.push(ctm);
          break;
        case "Q":
          ctm = saved.pop() ?? IDENTITY;
          break;
        case "cm":
          if (numbers.length === 6) ctm = multiply(numbers as unknown as Matrix, ctm);
          break;
        case "BT":
          lineX = 0;
          lineY = 0;
          current = undefined;
          break;
        case "ET":
          current = undefined;
          break;
        case "Tm":
          if (numbers.length === 6) {
            lineX = numbers[4] as number;
            lineY = numbers[5] as number;
            current = undefined;
          }
          break;
        case "Td":
          if (numbers.length === 2) move(numbers[0] as number, numbers[1] as number);
          break;
        case "TD":
          if (numbers.length === 2) {
            leading = -(numbers[1] as number);
            move(numbers[0] as number, numbers[1] as number);
          }
          break;
        case "TL":
          if (numbers.length === 1) leading = numbers[0] as number;
          break;
        case "T*":
          move(0, -leading);
          break;
        case "Tj":
          if (typeof last === "string") show(last);
          break;
        case "'":
        case '"':
          move(0, -leading);
          if (typeof last === "string") show(last);
          break;
        case "TJ":
          if (Array.isArray(last)) {
            for (const item of last) {
              if (typeof item === "string") show(item);
              else if (item < SPACE_ADJUSTMENT && current !== undefined && !current.text.endsWith(" ")) current.text += " ";
            }
          }
          break;
        default:
          break;
      }
      stack = [];
    }
  }
  return out;
}

/**
 * Pieces of text into lines: top to bottom, and left to right within a line.
 * A piece is a run shown without a move in between, so two of them are two
 * separate pieces of the page (a description and a price) and are joined by
 * two spaces. Blank pieces are dropped.
 */
function toLines(all: readonly Piece[]): string[] {
  const shown = all.filter((piece) => piece.text.trim() !== "");
  const byHeight = shown.map((piece, order) => ({ piece, order })).sort((a, b) => b.piece.y - a.piece.y || a.order - b.order);

  const lines: { y: number; pieces: { piece: Piece; order: number }[] }[] = [];
  for (const entry of byHeight) {
    const line = lines.at(-1);
    if (line !== undefined && Math.abs(line.y - entry.piece.y) <= LINE_TOLERANCE) line.pieces.push(entry);
    else lines.push({ y: entry.piece.y, pieces: [entry] });
  }
  return lines.map((line) =>
    line.pieces
      .sort((a, b) => a.piece.x - b.piece.x || a.order - b.order)
      .map(({ piece }) => piece.text.trim())
      .join("  "),
  );
}

/** The text of a PDF, one string per line, top to bottom. See the file's comment for what it will not read. */
export function extractPdfLines(pdf: Buffer): string[] {
  if (pdf.length > MAX_PDF_BYTES) throw unreadable(`it is larger than ${MAX_PDF_BYTES} bytes`);
  if (!pdf.subarray(0, 1024).toString("latin1").includes("%PDF-")) throw unreadable("it is not a PDF");
  if (/\/Encrypt\b/.test(pdf.toString("latin1"))) throw unreadable("it is encrypted");

  const objects = readObjects(pdf);
  assertSimpleFonts(objects);
  // A page at a time: two pages' pieces share heights, and must not be mixed into one line.
  return pageContents(objects).flatMap((page) => toLines(pieces(page.toString("latin1"))));
}
