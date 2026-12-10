import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./ids.js";

/**
 * A reader for the replies of DWR (Direct Web Remoting), the RPC layer behind
 * Renfe's sales site.
 *
 * A reply is a script, `r.handleCallback("<batch>","<call>",<value>);`, where
 * the value is a JavaScript object literal: unquoted keys, double-quoted strings
 * with `\uXXXX` escapes, numbers, `null`, `true`, `false`. Running it would be
 * the easy way to read it, and running a script a third party sends is exactly
 * what this module exists not to do: it is a small recursive-descent reader that
 * knows those few literal forms and refuses everything else. No `eval`, no
 * `Function`, no `vm`.
 */

/** A value of the literal: what `JSON.parse` would give, plus nothing. */
export type DwrValue = string | number | boolean | null | DwrValue[] | { [key: string]: DwrValue };

/** Deep enough for any reply Renfe sends (about 8 levels), shallow enough that a hostile one cannot exhaust the stack. */
const MAX_DEPTH = 40;
/** The largest reply read: a fare search is about 40 KB, and a few hundred KB means something else answered. */
export const MAX_REPLY_CHARS = 2_000_000;

const CALLBACK = /(?:^|[\s;])r\.handleCallback\(\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,/;
const EXCEPTION = /(?:^|[\s;])r\.handleException\(/;

function changed(message: string, cause?: unknown): PontixError {
  return new PontixError("upstream_changed", message, { adapterId: ADAPTER_ID, ...(cause === undefined ? {} : { cause }) });
}

class Reader {
  #pos: number;
  constructor(
    readonly text: string,
    start: number,
  ) {
    this.#pos = start;
  }

  get position(): number {
    return this.#pos;
  }

  #fail(what: string): never {
    throw changed(`The Renfe reply is not the object literal expected: ${what} at offset ${this.#pos}`);
  }

  #skipSpace(): void {
    while (this.#pos < this.text.length && /\s/.test(this.text[this.#pos] as string)) this.#pos += 1;
  }

  /** Reads one value and leaves the position after it. */
  value(depth = 0): DwrValue {
    if (depth > MAX_DEPTH) this.#fail("nesting too deep");
    this.#skipSpace();
    const ch = this.text[this.#pos];
    if (ch === "{") return this.#object(depth);
    if (ch === "[") return this.#array(depth);
    if (ch === '"') return this.#string();
    if (ch === "-" || (ch !== undefined && ch >= "0" && ch <= "9")) return this.#number();
    for (const [word, result] of [
      ["null", null],
      ["undefined", null],
      ["true", true],
      ["false", false],
    ] as const) {
      if (this.text.startsWith(word, this.#pos) && !/[\w$]/.test(this.text[this.#pos + word.length] ?? "")) {
        this.#pos += word.length;
        return result;
      }
    }
    return this.#fail(ch === undefined ? "unexpected end" : `unexpected "${ch}"`);
  }

  #object(depth: number): DwrValue {
    const result: Record<string, DwrValue> = Object.create(null) as Record<string, DwrValue>;
    this.#pos += 1;
    this.#skipSpace();
    if (this.text[this.#pos] === "}") {
      this.#pos += 1;
      return result;
    }
    for (;;) {
      this.#skipSpace();
      const key = this.text[this.#pos] === '"' ? this.#string() : this.#identifier();
      this.#skipSpace();
      if (this.text[this.#pos] !== ":") this.#fail('expected ":"');
      this.#pos += 1;
      // `__proto__` as a key would be a plain own property here (null prototype), but a consumer
      // spreading the result into an ordinary object should never meet one.
      if (key !== "__proto__") result[key] = this.value(depth + 1);
      else this.value(depth + 1);
      this.#skipSpace();
      const next = this.text[this.#pos];
      this.#pos += 1;
      if (next === "}") return result;
      if (next !== ",") this.#fail('expected "," or "}"');
    }
  }

  #array(depth: number): DwrValue {
    const result: DwrValue[] = [];
    this.#pos += 1;
    this.#skipSpace();
    if (this.text[this.#pos] === "]") {
      this.#pos += 1;
      return result;
    }
    for (;;) {
      result.push(this.value(depth + 1));
      this.#skipSpace();
      const next = this.text[this.#pos];
      this.#pos += 1;
      if (next === "]") return result;
      if (next !== ",") this.#fail('expected "," or "]"');
    }
  }

  #identifier(): string {
    const match = /^[A-Za-z_$][\w$]*/.exec(this.text.slice(this.#pos, this.#pos + 200));
    if (match === null) return this.#fail("expected a key");
    this.#pos += match[0].length;
    return match[0];
  }

  #number(): number {
    const match = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(this.text.slice(this.#pos, this.#pos + 64));
    if (match === null) return this.#fail("malformed number");
    this.#pos += match[0].length;
    return Number(match[0]);
  }

  #string(): string {
    this.#pos += 1;
    let out = "";
    for (;;) {
      const ch = this.text[this.#pos];
      if (ch === undefined) return this.#fail("unterminated string");
      this.#pos += 1;
      if (ch === '"') return out;
      if (ch !== "\\") {
        out += ch;
        continue;
      }
      const esc = this.text[this.#pos];
      this.#pos += 1;
      switch (esc) {
        case "n":
          out += "\n";
          break;
        case "r":
          out += "\r";
          break;
        case "t":
          out += "\t";
          break;
        case "b":
          out += "\b";
          break;
        case "f":
          out += "\f";
          break;
        case '"':
        case "\\":
        case "/":
        case "'":
          out += esc;
          break;
        case "u":
        case "x": {
          const length = esc === "u" ? 4 : 2;
          const hex = this.text.slice(this.#pos, this.#pos + length);
          if (!new RegExp(`^[0-9a-fA-F]{${length}}$`).test(hex)) this.#fail("malformed escape");
          out += String.fromCharCode(Number.parseInt(hex, 16));
          this.#pos += length;
          break;
        }
        default:
          this.#fail("unknown escape");
      }
    }
  }
}

/**
 * The value a DWR reply returns to the call it answers.
 *
 * `upstream_changed` when the reply is not one: an exception DWR reports, a
 * reply that is not the callback form (a login page, a queue page, an error
 * page) or a literal this reader does not know.
 */
export function parseDwrReply(text: string): DwrValue {
  if (text.length > MAX_REPLY_CHARS) throw changed("The Renfe reply is far larger than any fare search");
  if (EXCEPTION.test(text)) throw changed("Renfe's sales site answered with an error instead of a result");
  const match = CALLBACK.exec(text);
  if (match === null) throw changed("The Renfe reply is not a DWR callback");

  const reader = new Reader(text, match.index + match[0].length);
  const value = reader.value();
  // What follows must be the end of the call, not more script.
  if (!/^\s*\)\s*;/.test(text.slice(reader.position, reader.position + 40))) {
    throw changed(`The Renfe reply has unexpected content after the value, at offset ${reader.position}`);
  }
  return value;
}
