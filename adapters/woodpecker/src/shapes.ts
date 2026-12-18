import { applyMapper, upstreamChanged, z } from "@pontix/core/adapter";
import { ADAPTER_ID, MAPPERS } from "./mappers.js";
import { block, instant, oneLine, secondsBetween } from "./text.js";

/**
 * What the tools promise, in code. Where a value is read from is data
 * (`mappers.json`); what a caller receives is not, and every mapped result is
 * validated against these before it leaves.
 *
 * Only the fields a person asking about a build needs. A Woodpecker object
 * carries far more (variables, environment, agent ids, forge and clone links,
 * changed files, author avatars) and none of it is read, so none of it can leak.
 */

/** A repository the server knows, as the other calls address it. */
export interface RepoRef {
  readonly id: number;
  readonly fullName: string;
}

/** A repository id goes into the path of every later request, a write among them, so only a positive whole number is used. */
export function repoId(value: unknown, payload: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw upstreamChanged(ADAPTER_ID, "A repository's id", payload);
  return value;
}

/** The id and full name out of a repository lookup answer. Nothing else of the repository is read. */
export function toRepoRef(payload: unknown): RepoRef {
  const mapped = applyMapper(MAPPERS, "repoLookup", payload, ADAPTER_ID);
  return { id: repoId(mapped["id"], payload), fullName: oneLine(mapped["fullName"], 200) as string };
}

export const LIMITS = {
  /** Characters of a commit subject or a branch name. */
  subject: 200,
  name: 120,
  /** Characters of a step's or a pipeline's error text. */
  error: 600,
  workflows: 50,
  /** Steps listed for one pipeline, across all its workflows. */
  steps: 300,
  pipelineErrors: 20,
} as const;

export const pipelineSummary = z.object({
  number: z.number().int(),
  status: z.string(),
  event: z.string().nullable(),
  branch: z.string().nullable(),
  commit: z.string().nullable(),
  message: z.string().nullable(),
  author: z.string().nullable(),
  createdAt: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  durationSeconds: z.number().nullable(),
  url: z.string(),
});

export type PipelineSummary = z.infer<typeof pipelineSummary>;

/** The address of a page of the Woodpecker web UI. `serverUrl` ends with a slash, and carries the sub-path when there is one. */
export function webUrl(serverUrl: string, path: string): string {
  return `${serverUrl}${path.replace(/^\/+/, "")}`;
}

export function pipelineUrl(serverUrl: string, repo: RepoRef, number: number): string {
  return webUrl(serverUrl, `repos/${repo.id}/pipeline/${number}`);
}

/** One pipeline from a list or a detail answer; the same fields either way. */
export function toPipelineSummary(payload: unknown, repo: RepoRef, serverUrl: string): PipelineSummary {
  const mapped = applyMapper(MAPPERS, "pipelineRow", payload, ADAPTER_ID);
  const number = mapped["number"] as number;
  return pipelineSummary.parse({
    number,
    status: oneLine(mapped["status"], LIMITS.name),
    event: oneLine(mapped["event"], LIMITS.name),
    branch: oneLine(mapped["branch"], LIMITS.subject),
    // Eight characters identify a commit the way every forge shows it.
    commit: typeof mapped["commit"] === "string" ? oneLine(mapped["commit"].slice(0, 8), 8) : null,
    message: oneLine(mapped["message"], LIMITS.subject),
    author: oneLine(mapped["author"], LIMITS.name),
    createdAt: instant(mapped["created"]),
    startedAt: instant(mapped["started"]),
    finishedAt: instant(mapped["finished"]),
    durationSeconds: secondsBetween(mapped["started"], mapped["finished"]),
    url: pipelineUrl(serverUrl, repo, number),
  });
}

export const stepDetail = z.object({
  id: z.number().int(),
  name: z.string(),
  state: z.string(),
  type: z.string().nullable(),
  exitCode: z.number().nullable(),
  error: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  durationSeconds: z.number().nullable(),
});

export const workflowDetail = z.object({
  name: z.string(),
  state: z.string(),
  error: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  steps: z.array(stepDetail),
});

export const pipelineIssue = z.object({
  type: z.string().nullable(),
  message: z.string(),
  isWarning: z.boolean(),
});

export type StepDetail = z.infer<typeof stepDetail>;
export type WorkflowDetail = z.infer<typeof workflowDetail>;
export type PipelineIssue = z.infer<typeof pipelineIssue>;

function toStep(payload: unknown): StepDetail {
  const mapped = applyMapper(MAPPERS, "step", payload, ADAPTER_ID);
  return stepDetail.parse({
    id: mapped["id"],
    name: oneLine(mapped["name"], LIMITS.name),
    state: oneLine(mapped["state"], LIMITS.name),
    type: oneLine(mapped["type"], LIMITS.name),
    exitCode: mapped["exitCode"],
    error: block(mapped["error"], LIMITS.error),
    startedAt: instant(mapped["started"]),
    finishedAt: instant(mapped["finished"]),
    durationSeconds: secondsBetween(mapped["started"], mapped["finished"]),
  });
}

/** The key is `omitempty` on the server: a pipeline that never got as far as a workflow has none. */
function listAt(payload: unknown, key: string): unknown[] {
  if (typeof payload !== "object" || payload === null) return [];
  const value = (payload as Record<string, unknown>)[key];
  return Array.isArray(value) ? value : [];
}

export interface Workflows {
  readonly workflows: WorkflowDetail[];
  /** Workflows or steps beyond the bounds, left out. */
  readonly omitted: { readonly workflows: number; readonly steps: number };
}

/** A pipeline's workflows with their steps, bounded in both. */
export function toWorkflows(payload: unknown): Workflows {
  const raw = listAt(payload, "workflows");
  const omitted = { workflows: Math.max(0, raw.length - LIMITS.workflows), steps: 0 };
  let stepsLeft: number = LIMITS.steps;

  const workflows = raw.slice(0, LIMITS.workflows).map((entry) => {
    const mapped = applyMapper(MAPPERS, "workflow", entry, ADAPTER_ID);
    const children = listAt(entry, "children");
    const taken = children.slice(0, stepsLeft);
    stepsLeft -= taken.length;
    omitted.steps += children.length - taken.length;
    return workflowDetail.parse({
      name: oneLine(mapped["name"], LIMITS.name),
      state: oneLine(mapped["state"], LIMITS.name),
      error: block(mapped["error"], LIMITS.error),
      startedAt: instant(mapped["started"]),
      finishedAt: instant(mapped["finished"]),
      steps: taken.map(toStep),
    });
  });
  return { workflows, omitted };
}

export interface Issues {
  readonly issues: PipelineIssue[];
  /** Issues beyond the bound, left out. They are warnings first: errors are listed before warnings. */
  readonly omitted: number;
}

/**
 * The configuration errors and warnings Woodpecker recorded for a pipeline, errors first (each group in the server's order)
 * so that a bound can only ever cut warnings before it cuts the error that explains a failure.
 */
export function toPipelineIssues(payload: unknown): Issues {
  const all = listAt(payload, "errors").map((entry) => {
    const mapped = applyMapper(MAPPERS, "pipelineError", entry, ADAPTER_ID);
    return pipelineIssue.parse({
      type: oneLine(mapped["type"], LIMITS.name),
      message: block(mapped["message"], LIMITS.error) ?? "(no message)",
      isWarning: mapped["isWarning"] === true,
    });
  });
  const ordered = [...all.filter((issue) => !issue.isWarning), ...all.filter((issue) => issue.isWarning)];
  return { issues: ordered.slice(0, LIMITS.pipelineErrors), omitted: Math.max(0, ordered.length - LIMITS.pipelineErrors) };
}

/** Steps that ended badly. `killed` is left out: it is what a step is when a failure elsewhere cancelled it. */
export function isFailedState(state: string): boolean {
  return state === "failure" || state === "error";
}

/** A workflow that ended badly. One a person cancelled (`killed`) did not fail, it was stopped. */
export function isFailingWorkflow(state: string): boolean {
  return state === "failure" || state === "error";
}
