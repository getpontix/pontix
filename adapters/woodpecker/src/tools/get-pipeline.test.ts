import { describe, expect, it } from "vitest";
import { SERVER, fakeSession } from "../__fixtures__/fake-session.js";
import configError from "../__fixtures__/pipeline-config-error.json" with { type: "json" };
import failed from "../__fixtures__/pipeline-failed.json" with { type: "json" };
import { getPipeline, getPipelineInput, toPipelineDetail, type PipelineDetail } from "./get-pipeline.js";

const repo = { id: 12, fullName: "acme/api" };
const run = (input: Record<string, unknown>, payload: unknown) => {
  const { session, calls } = fakeSession({ "/repos/12/pipelines/41": payload });
  return getPipeline.execute(session, getPipelineInput.parse(input), {} as never).then((result) => ({ result: result as PipelineDetail, calls }));
};

describe("woodpecker_get_pipeline", () => {
  it("returns the pipeline with its workflows and steps and each one's state", async () => {
    const { result, calls } = await run({ repo: "acme/api", number: 41 }, failed);
    expect(calls.map((call) => call.path)).toEqual(["/repos/12/pipelines/41"]);
    expect(result.repo).toBe("acme/api");
    expect(result.pipeline).toMatchObject({ number: 41, status: "failure", url: `${SERVER}repos/12/pipeline/41` });
    expect(result.workflows.map((workflow) => [workflow.name, workflow.state, workflow.steps.length])).toEqual([["ci", "failure", 5], ["notify", "success", 2]]);
    expect(result.workflows[0]?.steps.map((step) => [step.name, step.state, step.exitCode])).toEqual([
      ["clone", "success", 0],
      ["test", "failure", 1],
      ["lint", "failure", 2],
      ["deploy", "killed", 137],
      ["report", "skipped", 0],
    ]);
    expect(result.workflows[0]?.steps[0]).toMatchObject({ id: 100, type: "clone", durationSeconds: 40, startedAt: "2026-12-11T14:40:10.000Z" });
    expect(result.issues).toEqual([]);
    expect(result.omitted).toEqual({ workflows: 0, steps: 0 });
  });

  it("returns the configuration errors and warnings of a pipeline that never got to run", async () => {
    const { result } = await run({ repo: "acme/api", number: 41 }, configError);
    expect(result.workflows).toEqual([]);
    expect(result.issues).toEqual([
      { type: "linter", message: "Invalid or missing field 'steps': at least one step is required", isWarning: false },
      { type: "deprecation", message: "Please use 'when.event' instead of 'when.ref'", isWarning: true },
    ]);
    expect(result.pipeline.status).toBe("error");
  });

  it("returns no variable, environment, agent, path or link it was not told to choose", async () => {
    const { result } = await run({ repo: "acme/api", number: 41 }, failed);
    const text = JSON.stringify(result);
    for (const forbidden of ["LEAK", "CI_SECRET_HINT", "DEPLOY_KEY", "agent", "platform", "uuid", "secret-plan", "forge.example", "alice@acme"]) expect(text).not.toContain(forbidden);
  });

  it("bounds the workflows and steps it lists, and says how many it left out", () => {
    const steps = (count: number) => Array.from({ length: count }, (_, index) => ({ id: index + 1, name: `s${index}`, state: "success" }));
    const payload = {
      number: 41,
      status: "success",
      workflows: Array.from({ length: 60 }, (_, index) => ({ name: `w${index}`, state: "success", children: steps(10) })),
    };
    const detail = toPipelineDetail(payload, repo, SERVER);
    expect(detail.workflows).toHaveLength(50);
    expect(detail.workflows.reduce((sum, workflow) => sum + workflow.steps.length, 0)).toBe(300);
    expect(detail.omitted).toEqual({ workflows: 10, steps: 200 });
  });

  it("lists errors before warnings, in the server's order within each, and counts what the bound cut", () => {
    const errors = [
      ...Array.from({ length: 15 }, (_, index) => ({ type: "deprecation", message: `warn ${index}`, is_warning: true })),
      { type: "linter", message: "the real error", is_warning: false },
      ...Array.from({ length: 15 }, (_, index) => ({ type: "deprecation", message: `warn ${index + 15}`, is_warning: true })),
      { type: "compiler", message: "second error", is_warning: false },
    ];
    const detail = toPipelineDetail({ number: 1, status: "error", errors }, repo, SERVER);
    expect(detail.issues).toHaveLength(20);
    expect(detail.issues.slice(0, 2).map((issue) => issue.message)).toEqual(["the real error", "second error"]);
    expect(detail.issues[2]?.message).toBe("warn 0");
    expect(detail.issues[19]?.message).toBe("warn 17");
    expect(detail.omittedIssues).toBe(12);
  });

  it("copes with a pipeline that has no errors key and no workflows key", () => {
    const detail = toPipelineDetail({ number: 1, status: "success", errors: null }, repo, SERVER);
    expect(detail).toMatchObject({ issues: [], omittedIssues: 0, workflows: [], omitted: { workflows: 0, steps: 0 } });
  });

  it("copes with a pipeline that has no workflows key at all", () => {
    expect(toPipelineDetail({ number: 1, status: "pending" }, repo, SERVER).workflows).toEqual([]);
  });

  it("raises upstream-changed when a step has lost its id or name", () => {
    for (const child of [{ name: "x", state: "success" }, { id: 1, state: "success" }]) {
      const payload = { number: 1, status: "failure", workflows: [{ name: "ci", state: "failure", children: [child] }] };
      expect(() => toPipelineDetail(payload, repo, SERVER)).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    }
  });

  it("cuts a very long error text and strips terminal codes from it", () => {
    const payload = { number: 1, status: "failure", workflows: [{ name: "ci", state: "failure", error: "\u001b[31m" + "e".repeat(2000), children: [] }] };
    const error = toPipelineDetail(payload, repo, SERVER).workflows[0]?.error;
    expect(error).toHaveLength(600);
    expect(error).not.toContain("\u001b");
  });

  it.each([{ repo: "acme/api", number: 0 }, { repo: "acme/api", number: 1.5 }, { repo: "acme/api" }, { repo: "../x/y", number: 1 }])("refuses the input %j", (input) => {
    expect(getPipelineInput.safeParse(input).success).toBe(false);
  });

  it("declares what it returns about other people, and is read-only", () => {
    expect(getPipeline.readOnly).toBe(true);
    expect(getPipeline.thirdPartyData).toEqual(["commit messages and authors"]);
  });
});
