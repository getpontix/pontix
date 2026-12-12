import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { ID } from "./config.js";

const run = promisify(execFile);

/** What one capture said about a tool that did not answer as the connector expects. */
export interface FailedTool {
  /** The tool's name, or `login` when the sign-in itself did not read. */
  readonly tool: string;
  readonly problem: string;
}

/**
 * What a read-only capture against this install's own account came to.
 *
 * The connector's published `verifiedAt` is the maintainer's claim about it;
 * this is a separate, per-install fact, and it is never written back to the
 * adapter.
 */
export interface FieldConfirmation {
  /** `YYYY-MM-DD`, in UTC. */
  readonly at: string;
  readonly account: string;
  readonly ok: boolean;
  readonly failed?: readonly FailedTool[];
}

/** Only the sources whose field names can be guesses have anything to confirm. */
export function needsConfirmation(module: { verifiedAt?: string | undefined; sourceKind: string }): boolean {
  return (
    module.verifiedAt === undefined &&
    (module.sourceKind === "private_api" || module.sourceKind === "browser_automation")
  );
}

/**
 * Failure codes that prove nothing about the field names: they say how the
 * service or the session was at that moment (or that a page wanted the owner),
 * not what its responses look like. A capture that failed only like this proved nothing
 * about the field names, so recording it would put "could not confirm" on a
 * connector that works.
 *
 * A failure with no code is not here on purpose: a mapping failure is coded
 * `upstream_changed` (core `mapper.ts`), but a tool whose output fails its own
 * schema throws a plain error, and that one is about the shape of the response.
 */
const NO_FIELD_EVIDENCE = new Set([
  "upstream_unavailable",
  "rate_limited",
  "auth_required",
  "auth_failed",
  "outcome_unknown",
  // The site wanted the owner's human check, so the call saw a challenge page and
  // never a response: that says nothing about the field names either.
  "human_check_required",
]);

function provesNothingAboutFields(code: unknown): boolean {
  return typeof code === "string" && NO_FIELD_EVIDENCE.has(code);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PROBLEM_MAX = 200;

function clip(text: string): string {
  return text.length > PROBLEM_MAX ? `${text.slice(0, PROBLEM_MAX - 1)}…` : text;
}

/** The file's contents, checked entry by entry: anyone who holds the volume can edit it. */
export function readConfirmations(path: string): Record<string, FieldConfirmation> {
  if (!existsSync(path)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, FieldConfirmation> = {};
    for (const [id, raw] of Object.entries(parsed)) {
      if (!ID.test(id) || typeof raw !== "object" || raw === null) continue;
      const entry = raw as { at?: unknown; account?: unknown; ok?: unknown; failed?: unknown };
      if (typeof entry.at !== "string" || !DATE.test(entry.at) || typeof entry.account !== "string") continue;
      const failed = Array.isArray(entry.failed)
        ? entry.failed.flatMap((item: unknown): FailedTool[] => {
            const { tool, problem } = (item ?? {}) as { tool?: unknown; problem?: unknown };
            return typeof tool === "string" && typeof problem === "string"
              ? [{ tool: clip(tool), problem: clip(problem) }]
              : [];
          })
        : [];
      out[id] = {
        at: entry.at,
        account: clip(entry.account),
        ok: entry.ok === true,
        ...(failed.length > 0 ? { failed } : {}),
      };
    }
    return out;
  } catch {
    return {};
  }
}

/** Written aside and renamed, so a reader never meets half a file. */
export function recordConfirmation(path: string, id: string, confirmation: FieldConfirmation): void {
  const next = { ...readConfirmations(path), [id]: confirmation };
  mkdirSync(dirname(path), { recursive: true });
  const staging = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  try {
    writeFileSync(staging, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    renameSync(staging, path);
  } catch (error) {
    rmSync(staging, { force: true });
    throw error;
  }
}

/**
 * Reads a capture report and decides what it proves.
 *
 * Undefined when it proves nothing: an unreadable answer, a run in which
 * every tool came back empty (an empty answer says nothing about the names of
 * its fields), or one whose only failures prove nothing about the fields. When those and real
 * failures mix, the real ones are recorded and the others left out.
 */
export function interpretCapture(
  stdout: string,
  account: string,
  today: string = new Date().toISOString().slice(0, 10),
): FieldConfirmation | undefined {
  let report: { login?: { ok?: unknown; problem?: unknown; code?: unknown }; tools?: unknown };
  try {
    report = JSON.parse(stdout) as typeof report;
  } catch {
    return undefined;
  }
  if (typeof report.login !== "object" || report.login === null || !Array.isArray(report.tools)) return undefined;

  const failed: FailedTool[] = [];
  let noEvidence = 0;
  if (report.login.ok !== true && provesNothingAboutFields(report.login.code)) {
    noEvidence += 1;
  } else if (report.login.ok !== true) {
    failed.push({
      tool: "login",
      problem: clip(typeof report.login.problem === "string" ? report.login.problem : "no answer"),
    });
  }
  let answered = 0;
  let empty = 0;
  for (const item of report.tools as unknown[]) {
    const tool = (item ?? {}) as { name?: unknown; ok?: unknown; empty?: unknown; problem?: unknown; code?: unknown };
    if (typeof tool.name !== "string") continue;
    if (tool.ok !== true && provesNothingAboutFields(tool.code)) {
      noEvidence += 1;
      continue;
    }
    if (tool.ok !== true) {
      failed.push({
        tool: clip(tool.name),
        problem: clip(typeof tool.problem === "string" ? tool.problem : "no answer"),
      });
      continue;
    }
    answered += 1;
    if (tool.empty === true) empty += 1;
  }

  if (failed.length === 0 && noEvidence > 0) return undefined;
  if (failed.length === 0 && answered > 0 && empty === answered) return undefined;
  return { at: today, account, ok: failed.length === 0, ...(failed.length > 0 ? { failed } : {}) };
}

/**
 * Runs `pontix capture <id> --json` (read-only: never `--write`) and returns
 * what it proved, or nothing when it could not say.
 *
 * Asked of the CLI, exactly like a check, and for the same reason: the panel
 * never loads adapter code. A capture that fails still prints its report and
 * exits non-zero, so the payload is read before the rejection is believed.
 */
export async function runCapture(
  cli: string,
  args: readonly string[],
  account: string,
): Promise<FieldConfirmation | undefined> {
  try {
    const { stdout } = await run(cli, ["capture", ...args, "--json"], { timeout: 60_000 });
    return interpretCapture(stdout, account);
  } catch (error: unknown) {
    const printed = (error as { stdout?: unknown }).stdout;
    return typeof printed === "string" && printed.trim() !== "" ? interpretCapture(printed, account) : undefined;
  }
}
