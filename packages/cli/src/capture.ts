import { writeFileSync } from "node:fs";
import {
  PontixError,
  RateLimiter,
  createLogger,
  recordMapping,
  resolveCredentials,
  type Adapter,
  type AdapterContext,
  type AdapterSession,
  type CredentialSource,
  type LogLevel,
  type Observation,
} from "@pontix/core";
import { persistFor, refusingFileStore, type CredentialWriter } from "@pontix/mcp-runtime";

/**
 * Runs a connector's read-only tools against the live service and reports which
 * candidate key each field actually read from.
 *
 * This is what turns `*.hypothesis.json` into a connector that works. Every
 * field name in an undocumented API starts as a guess with a list of plausible
 * spellings; one real call tells you which one is real, and the rest are noise
 * that can be deleted.
 *
 * **Nothing here observes a value.** That is the design, not a courtesy: this
 * runs against somebody's own account, where the response carries their name,
 * their address and their payment details. Key names are all that is needed to
 * collapse a candidate list, so key names are all that is recorded — the same
 * rule the drift report follows, for the same reason.
 */
export interface FieldReport {
  readonly mapper: string;
  readonly field: string;
  /** Absent when no candidate matched, which is the field needing attention. */
  readonly key?: string;
  readonly candidates: readonly string[];
  /** Which rule answered: 0 the field's own, 1 its first `or`, and so on. */
  readonly depth: number;
  /** What the payload did have, when nothing matched. Key names only. */
  readonly present?: readonly string[];
}

export interface CaptureReport {
  readonly module: string;
  /** Present only for an account other than the primary one. */
  readonly account?: string;
  /**
   * How the login went, reported rather than thrown.
   *
   * A login that fails used to end the run with a bare error, which is the
   * worst moment for this command to stop talking: the login is the response
   * whose field names are least confirmed, and its own observations — which
   * candidate hit, what the payload actually had — were being discarded along
   * with the report they belonged in.
   */
  readonly login: { readonly ok: boolean; readonly problem?: string; readonly code?: string };
  /**
   * `code` is the failure's `PontixError` code, when it has one. The free-text
   * problem cannot say whether a failure is about the connector's field names or
   * just a bad moment (a 5xx, a rate limit), and a reader deciding what to record
   * must not guess that from prose.
   */
  readonly tools: readonly {
    name: string;
    ok: boolean;
    empty?: boolean;
    needsInput?: boolean;
    problem?: string;
    code?: string;
  }[];
  readonly fields: readonly FieldReport[];
}

export async function capture(
  adapter: Adapter<AdapterSession>,
  env: NodeJS.ProcessEnv,
  logLevel: LogLevel,
  /**
   * The credential store, consulted before `env` exactly as `check` and `serve`
   * do (`resolveCredentials` owns the precedence). Optional, so a run with no
   * store still reads the environment alone, as it always did.
   */
  store?: CredentialSource,
  /** Another account of the connector; absent for the primary one. */
  account?: string,
  /** Where a credential rotated during the run is saved; see `checkModule`. */
  writer?: CredentialWriter,
): Promise<CaptureReport> {
  const logger = createLogger(logLevel, adapter.id);
  const credentials = resolveCredentials(adapter.credentials, env, adapter.id, store, account);
  const context: AdapterContext = {
    credentials,
    logger,
    // Slow on purpose. A capture run is the first time a real account is
    // touched, and being impolite on that call is how the account gets noticed.
    limiter: new RateLimiter(10),
    // Same as `check`: a capture run reads, but its login can rotate a token,
    // and dropping that would leave the stored one dead for the next start.
    persistCredential: persistFor(adapter, account, credentials, env, store, logger, {
      writer: () => writer,
      alive: () => true,
    }).persist,
    // Nothing here serves a download link, so there is nowhere to collect a file.
    files: refusingFileStore,
  };

  const session = await adapter.createSession(context);
  const tools: CaptureReport["tools"][number][] = [];
  const seen = new Map<string, FieldReport>();

  try {
    // The login is observed like any other response, because it is one. Its
    // field names are the least confirmed in a connector — nobody captures a
    // login twice — and they used to be the only ones this run could not see,
    // back when they were candidate arrays in code instead of definitions.
    //
    // Wrapped around the healthcheck rather than around a login call, because
    // there is no login call to make: the token is resolved lazily, and the
    // healthcheck is what first asks for one.
    const { result: refused, observed: fromLogin } = await recordMapping(async () => {
      try {
        await session.healthcheck();
        return undefined;
      } catch (error: unknown) {
        return error;
      }
    });
    for (const observation of fromLogin) merge(seen, observation);

    if (refused !== undefined) {
      // No tool can succeed without a session, and running four of them to
      // collect four copies of the same authentication error would be noise on
      // top of a live account. The report says why it stopped.
      return {
        module: adapter.id,
        ...(account === undefined ? {} : { account }),
        login: { ok: false, problem: describe(refused), ...codeOf(refused) },
        tools,
        fields: [...seen.values()],
      };
    }

    for (const tool of adapter.tools) {
      // Read-only only. A capture run must not create, change or delete
      // anything on an account it is only trying to learn the shape of.
      if (!tool.readOnly) continue;

      // Whatever the schema's own defaults are — the first page, the default
      // size. Asking for anything else would be guessing on the operator's
      // behalf.
      // A tool that cannot run without the person's own words — a search needs
      // a query — is skipped, never handed an invented one: Pontix would be
      // searching on somebody's account for something they never asked about.
      const defaults = tool.input.safeParse({});
      if (!defaults.success) {
        tools.push({ name: tool.name, ok: true, empty: true, needsInput: true });
        continue;
      }
      const input = defaults.data;
      // The failure comes back from the one call, never from a second one. An
      // earlier version re-ran the tool just to name what went wrong, which
      // called a live service twice for every tool — a wasted request against
      // somebody's account, and exactly the impoliteness this project is built
      // to avoid. A test caught it by counting.
      const { result: thrown, observed } = await recordMapping(async () => {
        try {
          await tool.execute(session, input, context);
          return undefined;
        } catch (error: unknown) {
          return error;
        }
      });

      // A call that returned nothing to map is not a failure. An account with
      // no upcoming matches is an account behaving normally, and reporting it
      // as FAIL would send somebody to debug a connector that works. It is
      // reported as "nothing to learn from", which is what it is.
      const problem = thrown === undefined ? undefined : describe(thrown);

      tools.push({
        name: tool.name,
        ok: problem === undefined,
        ...(problem === undefined && observed.length === 0 ? { empty: true } : {}),
        ...(problem === undefined ? {} : { problem, ...codeOf(thrown) }),
      });

      for (const observation of observed) merge(seen, observation);
    }
  } finally {
    await session.close();
  }

  return { module: adapter.id, ...(account === undefined ? {} : { account }), login: { ok: true }, tools, fields: [...seen.values()] };
}

/** The `PontixError` code of whatever was thrown; a plain error has none. */
function codeOf(thrown: unknown): { code?: string } {
  return thrown instanceof PontixError ? { code: thrown.code } : {};
}

/** Whatever was thrown, as something a person can read. */
function describe(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}

/**
 * A field is reported once, and a key that matched anywhere wins.
 *
 * A list endpoint maps the same row shape many times, and one row missing an
 * optional field must not overwrite the answer another row gave.
 */
function merge(seen: Map<string, FieldReport>, observation: Observation): void {
  const id = `${observation.mapper}.${observation.field}`;
  const existing = seen.get(id);
  if (existing !== undefined && existing.key !== undefined) return;
  seen.set(id, observation);
}


/**
 * Rewrites a definition file, collapsing each candidate list to the name that
 * hit.
 *
 * A field nothing matched keeps its full list. Collapsing it would replace a
 * guess that might still be right with an empty one that cannot be.
 */
export function collapse(definitions: string, fields: readonly FieldReport[]): string {
  const parsed = JSON.parse(definitions) as Record<string, unknown>;

  for (const field of fields) {
    if (field.key === undefined) continue;
    const mapper = parsed[field.mapper] as
      | { fields?: Record<string, MutableRule> }
      | undefined;

    // Follow the `or` chain to the rule that actually answered. Collapsing the
    // field's own list because a fallback found the value leaves a definition
    // that works by accident and says the wrong thing about why — and trims a
    // spelling that was the whole reason the primary rule existed.
    let rule: MutableRule | undefined = mapper?.fields?.[field.field];
    for (let step = 0; step < field.depth && rule !== undefined; step += 1) rule = rule.or;

    if (rule === undefined || !Array.isArray(rule.from)) continue;
    if (!rule.from.includes(field.key)) continue;
    rule.from = [field.key];
  }

  return `${JSON.stringify(parsed, null, 2)}\n`;
}

interface MutableRule {
  from?: string[];
  or?: MutableRule;
}

/**
 * What `writeCollapsed` did to the file.
 *
 * `unchanged` means the collapse altered nothing a reader of the definitions
 * would see, so the file was not touched.
 */
export type CollapseOutcome = "collapsed" | "unchanged";

/**
 * Writes the collapsed definitions, but only when collapsing changed something.
 *
 * `collapse` re-serialises the whole file, so writing its output unconditionally
 * turns a run that collapsed nothing into a diff of the file's deliberate
 * hand formatting (119 lines on `adapters/gcal/mappers.json`, none of them a
 * change to a candidate list). That noise hides real collapses and invites
 * somebody to commit churn.
 *
 * "Changed" is judged on the parsed content, not the bytes: the input is
 * normalised through the same parse and `JSON.stringify` that `collapse` ends
 * with, so pure reformatting and an already-canonical file both compare equal.
 * Nothing is read back from disk; the caller hands in what it read.
 */
export function writeCollapsed(
  path: string,
  definitions: string,
  fields: readonly FieldReport[],
): CollapseOutcome {
  const normalised = `${JSON.stringify(JSON.parse(definitions), null, 2)}\n`;
  const collapsed = collapse(definitions, fields);
  if (collapsed === normalised) return "unchanged";
  writeFileSync(path, collapsed);
  return "collapsed";
}

/** Human-readable, because the output of this is read once and acted on. */
export function formatReport(report: CaptureReport): string {
  const lines = [report.account === undefined ? report.module : `${report.module} (account ${report.account})`];

  if (!report.login.ok) {
    lines.push(`  FAIL login  — ${report.login.problem ?? "unknown"}`);
    lines.push("  no tool was run: without a session every one of them would repeat this.");
  }

  for (const tool of report.tools) {
    const state = !tool.ok ? "FAIL" : tool.empty === true ? "none" : "ok  ";
    const note = !tool.ok
      ? `  — ${tool.problem ?? "unknown"}`
      : tool.needsInput === true
        ? "  — skipped: it needs input from a person (a search needs a query)"
        : tool.empty === true
        ? "  — returned nothing to learn from; run again when the account has data"
        : "";
    lines.push(`  ${state} ${tool.name}${note}`);
  }

  const byMapper = new Map<string, FieldReport[]>();
  for (const field of report.fields) {
    const bucket = byMapper.get(field.mapper) ?? [];
    bucket.push(field);
    byMapper.set(field.mapper, bucket);
  }

  for (const [mapper, fields] of [...byMapper.entries()].sort()) {
    lines.push(`  ${mapper}`);
    for (const field of fields.sort((a, b) => a.field.localeCompare(b.field))) {
      lines.push(
        field.key === undefined
          ? `    ${field.field.padEnd(14)} —  tried: ${field.candidates.join(", ")}\n` +
            `    ${" ".repeat(14)}    it has: ${
              field.present === undefined || field.present.length === 0
                ? "(nothing — the container is absent or not an object)"
                : field.present.join(", ")
            }`
          : `    ${field.field.padEnd(14)} <- ${field.key}${
              field.candidates.length > 1 ? `   (of ${field.candidates.length})` : ""
            }`,
      );
    }
  }

  const unmatched = report.fields.filter((field) => field.key === undefined).length;
  lines.push(
    unmatched === 0
      ? "  every field matched. --write collapses the candidate lists."
      : `  ${unmatched} field(s) matched nothing: those need a look before --write.`,
  );
  return lines.join("\n");
}
