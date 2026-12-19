/**
 * Whether a Node version satisfies a package's `engines.node` range.
 *
 * Only to warn: a package that declares a newer Node than the one running may
 * well work (`@todoist/mcp` says `>=24` and runs on 22), so nothing here ever
 * blocks. That is also why the answer is three-valued: a range this does not
 * understand (a hyphen range, a tag) is `undefined`, and the caller says nothing
 * rather than guess. No dependency: the forms packages really use are few.
 */

type Triple = readonly [number, number, number];

interface Bound {
  readonly op: ">=" | ">" | "<=" | "<" | "=";
  readonly version: Triple;
}

const PARTIAL = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/;

function compare(a: Triple, b: Triple): number {
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] as number) - (b[i] as number);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** `22.22.1` and `v22.22.1-pre` read as 22.22.1; a pre-release tag does not change what the running Node supports. */
function parseVersion(text: string): Triple | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(text.trim());
  return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** `20`, `20.1`, `20.1.2` or `20.x`: the numbers given, and how many were. Undefined for anything else. */
function parsePartial(text: string): { readonly parts: readonly number[] } | undefined {
  const match = PARTIAL.exec(text);
  if (match === null) return undefined;
  const parts: number[] = [];
  for (const raw of match.slice(1)) {
    if (raw === undefined || /[xX*]/.test(raw)) break;
    parts.push(Number(raw));
  }
  return { parts };
}

const pad = (parts: readonly number[]): Triple => [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];

/** The bounds of one comparator, or undefined when it is not one this understands. */
function comparator(token: string): readonly Bound[] | undefined {
  const prefixed = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(token);
  if (prefixed === null) return undefined;
  const op = prefixed[1] ?? "";
  const partial = parsePartial(prefixed[2] as string);
  if (partial === undefined) return undefined;
  const { parts } = partial;
  const low = pad(parts);

  if (parts.length === 0) return op === "" || op === "=" || op === ">=" || op === "<=" ? [] : undefined;

  if (op === ">=") return [{ op: ">=", version: low }];
  if (op === "<") return [{ op: "<", version: low }];
  // `>20` or `<=20` over a partial version mean "past all of 20.x" and "up to all of 20.x".
  const next = (index: number): Triple => pad([...parts.slice(0, index), (parts[index] as number) + 1]);
  if (op === ">") return parts.length === 3 ? [{ op: ">", version: low }] : [{ op: ">=", version: next(parts.length - 1) }];
  if (op === "<=") return parts.length === 3 ? [{ op: "<=", version: low }] : [{ op: "<", version: next(parts.length - 1) }];

  if (op === "^") {
    // The leftmost non-zero number is the one that may not change.
    const major = parts[0] as number;
    const minor = parts[1];
    let upper: Triple;
    if (major > 0 || parts.length === 1) upper = next(0);
    else if ((minor as number) > 0 || parts.length === 2) upper = next(1);
    else upper = next(2);
    return [{ op: ">=", version: low }, { op: "<", version: upper }];
  }
  if (op === "~") return [{ op: ">=", version: low }, { op: "<", version: parts.length === 1 ? next(0) : next(1) }];

  // A bare or `=` version: exact when complete, else the whole 20.x or 20.1.x line.
  if (parts.length === 3) return [{ op: "=", version: low }];
  return [{ op: ">=", version: low }, { op: "<", version: next(parts.length - 1) }];
}

function satisfies(bound: Bound, version: Triple): boolean {
  const order = compare(version, bound.version);
  switch (bound.op) {
    case ">=":
      return order >= 0;
    case ">":
      return order > 0;
    case "<=":
      return order <= 0;
    case "<":
      return order < 0;
    case "=":
      return order === 0;
  }
}

/**
 * True when `version` is inside `range`, false when it is outside, undefined when
 * the range or the version is not something this reads. Understands `>=X`, `>X`,
 * `<=X`, `<X`, `X`, `^X`, `~X`, `X.x`, `*`, comparators joined by spaces (and)
 * and ranges joined by `||` (or).
 */
export function nodeRangeAllows(range: string, version: string): boolean | undefined {
  const running = parseVersion(version);
  if (running === undefined) return undefined;
  let any = false;
  for (const alternative of range.split("||")) {
    // "`>= 20`" has a space after the operator; glue it back before splitting on spaces.
    const tokens = alternative.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, "$1").split(/\s+/).filter((t) => t !== "");
    let bounds: Bound[] = [];
    for (const token of tokens) {
      const parsed = comparator(token);
      if (parsed === undefined) return undefined;
      bounds = [...bounds, ...parsed];
    }
    if (bounds.every((bound) => satisfies(bound, running))) any = true;
  }
  return any;
}
