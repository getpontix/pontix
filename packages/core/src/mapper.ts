import { ConduitError } from "./errors.js";
import { asUtcInstant } from "./instant.js";

/**
 * Field resolution as data rather than code.
 *
 * The split is by how often something changes, which is what the drift reports
 * actually showed: an upstream renames `results` to `pedidos` on a Tuesday and
 * the authentication flow stays untouched for months. Auth needs real logic and
 * stays code; a mapper is "this key goes there", which is a fact about a service
 * rather than a program — and a fact can be corrected without a release.
 *
 * What is deliberately **not** here: the output shapes. Those are the adapter's
 * contract with the model, they are validated by Zod in the adapter, and they
 * must not be editable by a definition that arrives from anywhere. A mapper may
 * change where a value is read from; it may not change what a tool promises.
 */

/**
 * How a raw value becomes a value in our shape. A closed set on purpose: an
 * arbitrary expression in a definition file is a program, and a program that
 * arrives over the wire is a different kind of project.
 */
export type Coercion =
  | "text"
  | "instant"
  | "number"
  | "money"
  | "count"
  | "present"
  | "boolean";

export interface FieldRule {
  /**
   * Candidate keys, in order of preference.
   *
   * A list rather than one name because these APIs are undocumented: listing
   * the plausible spellings means a rename the adapter could have survived does
   * not break it. One real call collapses each list to the name that hit.
   */
  readonly from: readonly string[];
  readonly as: Coercion;
  /**
   * Candidate keys to descend through first, one list per level.
   *
   * Undocumented APIs nest inconsistently: a venue arrives as
   * `{ tenant: { name } }` on one route and as a flat `venue_name` on another.
   * This is the path to the container; `from` then reads inside it.
   */
  readonly in?: readonly (readonly string[])[];
  /**
   * Where to look when this rule finds nothing.
   *
   * Tried against the **original** payload, not the container — that is the
   * point: it is the flat spelling when the nested one is absent. Chainable,
   * because a third spelling is always possible.
   */
  readonly or?: FieldRule;
  /** A missing required field is drift, not a null. */
  readonly required?: boolean;
}

export interface ObjectMapper {
  readonly kind: "object";
  /** Names the thing in a drift message: "The customer response". */
  readonly describe: string;
  readonly fields: Readonly<Record<string, FieldRule>>;
}

export interface PageMapper {
  readonly kind: "page";
  readonly describe: string;
  /**
   * Where the rows live in the envelope, which mapper reads each one, and what
   * the field is called in our shape. The output name is data too: an envelope
   * key is the upstream's word and `into` is ours, and conflating them is how a
   * rename upstream ends up renaming a tool's result.
   */
  readonly rows: {
    readonly from: readonly string[];
    readonly of: string;
    readonly into: string;
  };
  readonly fields?: Readonly<Record<string, FieldRule>>;
}

export type Mapper = ObjectMapper | PageMapper;
export type MapperSet = Readonly<Record<string, Mapper>>;

/**
 * Reports a shape mismatch with the keys the upstream sent — and only the keys.
 *
 * These payloads carry names, addresses and payment details. None of that
 * belongs in a message a model will read or a status file will keep, so values
 * never appear. The keys are what you need anyway: they are the correction.
 */
export function upstreamChanged(adapterId: string, what: string, payload: unknown): ConduitError {
  const keys =
    typeof payload === "object" && payload !== null
      ? Object.keys(payload as Record<string, unknown>).join(", ")
      : typeof payload;
  return new ConduitError(
    "upstream_changed",
    `${what} did not match the expected shape. Keys received: ${keys || "(none)"}`,
    { adapterId },
  );
}

/**
 * Which candidate key a field actually read from, for one run.
 *
 * **Key names only, never values.** That is not a limitation, it is the whole
 * safety property: this is recorded against a live account, and a real response
 * carries a name, an address and payment details. The names are also all that
 * is needed — one real call collapses a candidate list to the spelling that
 * hit, and nothing about the person is observed to learn it.
 */
export interface Observation {
  readonly mapper: string;
  readonly field: string;
  /** Absent when no candidate carried a value. */
  readonly key?: string;
  /**
   * Which rule answered: 0 is the field's own, 1 its first `or`, and so on.
   *
   * Without it a caller knows a key answered and not from where — and a tool
   * that collapses candidate lists then trims the wrong rule, leaving a
   * definition that works by accident and lies about why.
   */
  readonly depth: number;
  readonly candidates: readonly string[];
  /**
   * The keys the payload actually had, recorded only when nothing matched.
   *
   * Without this, "nothing matched" is a dead end — you know a field is wrong
   * and not what to call it. With it, one live call turns a broken field into a
   * one-word fix. Still key names and never values, which is what makes it safe
   * to look at a response from somebody's real account.
   */
  readonly present?: readonly string[];
}

/**
 * Ambient rather than a parameter, deliberately.
 *
 * The call path runs through an adapter's own `toCustomer(payload)`, and an
 * adapter has no business knowing whether something is watching. Scoped by
 * `recordMapping` so it cannot be left switched on, and single-shot: two
 * concurrent recordings would interleave, which is fine for the one tool that
 * uses this and would not be fine for anything else.
 */
let observer: ((observation: Observation) => void) | undefined;

export async function recordMapping<T>(
  run: () => Promise<T>,
): Promise<{ result: T; observed: Observation[] }> {
  const observed: Observation[] = [];
  observer = (observation) => observed.push(observation);
  try {
    return { result: await run(), observed };
  } finally {
    observer = undefined;
  }
}

/** The first candidate key that carries a value. */
function pick(payload: unknown, candidates: readonly string[]): unknown {
  if (typeof payload !== "object" || payload === null) return undefined;
  const record = payload as Record<string, unknown>;
  for (const key of candidates) {
    const value = record[key];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function text(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number") return String(value);
  return null;
}

/**
 * Money, reported as a number or as a decimal string in whatever convention the
 * service's country uses — a Spanish one writes 1234.56 as "1.234,56".
 *
 * When both separators appear the later one is the decimal point and the other
 * groups thousands. A single separator is genuinely ambiguous — "1.234" is 1234
 * in Spain and 1.234 in English — so it is left to `Number` rather than guessed
 * at. Guessing wrong here silently multiplies a total by a thousand.
 */
function money(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;

  const trimmed = value.trim();
  const lastComma = trimmed.lastIndexOf(",");
  const lastDot = trimmed.lastIndexOf(".");

  let normalised = trimmed;
  if (lastComma >= 0 && lastDot >= 0) {
    const grouping = lastComma > lastDot ? "." : ",";
    const decimal = lastComma > lastDot ? "," : ".";
    normalised = trimmed.split(grouping).join("").replace(decimal, ".");
  } else if (lastComma >= 0) {
    normalised = trimmed.replace(",", ".");
  }

  if (normalised === "") return null;
  const parsed = Number(normalised);
  return Number.isFinite(parsed) ? parsed : null;
}

/** A plain number, which these APIs report as either a number or a string. */
function numeric(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function count(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (Array.isArray(value)) return value.length;
  return null;
}

/**
 * A flag, keeping "said no" apart from "said nothing".
 *
 * Anything unrecognised is null rather than false, because those are different
 * answers: a plan the service says cannot be edited and a plan it did not
 * mention lead somewhere different, and collapsing them hands a model a
 * confident no it was never told.
 */
function flag(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  // JSON APIs do send flags as text. Only the two unambiguous spellings are
  // taken; "yes", "1" and "" are somebody's convention, not a boolean.
  if (value === "true") return true;
  if (value === "false") return false;
  return null;
}

function coerce(rule: FieldRule, raw: unknown): unknown {
  switch (rule.as) {
    case "text":
      return text(raw);
    case "instant":
      // A timestamp an API publishes with no zone. Marked as the UTC instant
      // it was measured to be, because handing a model `16:30:00` for a match
      // at 18:30 is two hours of error it has no way to detect.
      return asUtcInstant(raw) ?? null;
    case "number":
      return numeric(raw);
    case "money":
      return money(raw);
    case "count":
      return count(raw);
    case "present":
      // A pagination cursor is meaningful by existing, not by its value.
      return raw !== undefined;
    case "boolean":
      // Not `present`, which answers true for any value that exists at all —
      // including `false`. A field whose `false` is the answer needs reading,
      // not detecting, or a plan that says it cannot be edited is reported as
      // editable.
      return flag(raw);
  }
}

/**
 * Walks a container path, one candidate list per level.
 *
 * No guard for a missing level: `pick` already answers `undefined` for anything
 * that is not an object, so a broken path falls through on its own. A mutation
 * test proved an early return here was unreachable in effect, and defensive
 * code no test can justify implies a hazard that does not exist.
 */
/** The keys an object has, for saying what a field could have been called. */
function keysOf(payload: unknown): readonly string[] {
  if (typeof payload !== "object" || payload === null) return [];
  return Object.keys(payload as Record<string, unknown>);
}

function descend(payload: unknown, path: readonly (readonly string[])[]): unknown {
  let current = payload;
  for (const candidates of path) {
    current = pick(current, candidates);
  }
  return current;
}

/**
 * Reads one field, following `in` to a container and `or` to a fallback.
 *
 * A fallback is resolved against the original payload rather than the
 * container, which is what makes it useful: the flat spelling of a value that
 * is usually nested.
 */
function resolve(
  rule: FieldRule,
  payload: unknown,
  at?: { mapper: string; field: string },
  depth = 0,
): unknown {
  const container = rule.in === undefined ? payload : descend(payload, rule.in);
  const hit = rule.from.find((key) => pick(container, [key]) !== undefined);
  const value = coerce(rule, pick(container, rule.from));

  if ((value === null || value === undefined) && rule.or !== undefined) {
    // The fallback reports for itself, at its own depth, so a caller can tell
    // which rule answered and not merely that something did.
    return resolve(rule.or, payload, at, depth + 1);
  }

  if (observer !== undefined && at !== undefined) {
    observer({
      mapper: at.mapper,
      field: at.field,
      depth,
      ...(hit === undefined ? { present: keysOf(container) } : { key: hit }),
      candidates: rule.from,
    });
  }
  return value;
}

function applyFields(
  adapterId: string,
  mapperName: string,
  mapper: Mapper,
  fields: Readonly<Record<string, FieldRule>>,
  payload: unknown,
): Record<string, unknown> {
  const mapped: Record<string, unknown> = {};
  for (const [name, rule] of Object.entries(fields)) {
    const value = resolve(rule, payload, { mapper: mapperName, field: name });
    if (rule.required === true && (value === null || value === undefined)) {
      throw upstreamChanged(adapterId, mapper.describe, payload);
    }
    mapped[name] = value;
  }
  return mapped;
}

/**
 * Applies a named mapper to a payload.
 *
 * Returns a plain object for the adapter to validate against its own Zod shape.
 * Two steps on purpose: this one may be driven by data, and the next one — what
 * the tool actually promises — may not.
 */
export function applyMapper(
  set: MapperSet,
  name: string,
  payload: unknown,
  adapterId: string,
  extra: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const mapper = set[name];
  if (mapper === undefined) {
    // A plain Error, not a ConduitError, on purpose. A definition naming a
    // mapper that does not exist is a bug in the definition — not drift, not an
    // upstream problem, and nothing a model should reason about. The runtime
    // turns an unrecognised error into a fixed sentence, which is exactly the
    // right outcome: it neither leaks nor pretends the service changed.
    throw new Error(`Adapter "${adapterId}" has no mapper named "${name}".`);
  }

  if (mapper.kind === "object") {
    return { ...applyFields(adapterId, name, mapper, mapper.fields, payload), ...extra };
  }

  // A bare array is handled too: an endpoint that looks paginated is not always
  // paginated, and the envelope is the part most likely to be renamed.
  const rows = Array.isArray(payload) ? payload : pick(payload, mapper.rows.from);
  if (!Array.isArray(rows)) throw upstreamChanged(adapterId, mapper.describe, payload);

  return {
    [mapper.rows.into]: rows.map((row) => applyMapper(set, mapper.rows.of, row, adapterId)),
    ...applyFields(adapterId, name, mapper, mapper.fields ?? {}, payload),
    ...extra,
  };
}
