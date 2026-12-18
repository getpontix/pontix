import { PontixError } from "@pontix/core/adapter";
import { describe, expect, it } from "vitest";
import { SERVER, fakeSession, type Route } from "../__fixtures__/fake-session.js";
import running from "../__fixtures__/pipeline-running.json" with { type: "json" };
import { restartPipeline, restartPipelineInput, type RestartedPipeline } from "./restart-pipeline.js";

const run = (input: Record<string, unknown>, answer: Route) => {
  const fake = fakeSession({}, {}, { "/repos/12/pipelines/41": answer });
  return restartPipeline.execute(fake.session, restartPipelineInput.parse(input), {} as never).then((result) => ({ result: result as RestartedPipeline, ...fake }));
};

describe("woodpecker_restart_pipeline", () => {
  it("is a write tool, off unless allowed, and declares the third-party text its answer carries", () => {
    expect(restartPipeline.readOnly).toBe(false);
    expect(restartPipeline.thirdPartyData).toEqual(["commit messages and authors"]);
    expect(restartPipeline.cacheTtlMs).toBeUndefined();
    expect(restartPipeline.descriptions?.["es"]).toBeTruthy();
  });

  it("posts to the pipeline's path with nothing else, and reads nothing", async () => {
    const { calls, postCalls, post } = await run({ repo: "acme/api", number: 41 }, running);
    expect(post).toHaveBeenCalledTimes(1);
    expect(postCalls.map((call) => call.path)).toEqual(["/repos/12/pipelines/41"]);
    // The lookup is the session's `repo`, not a `get`: no read happens, and the options carry no query to override anything.
    expect(calls).toEqual([]);
    expect(Object.keys(postCalls[0]?.options ?? {}).sort()).toEqual(["forbidden", "notFound", "what"]);
  });

  it("returns the new pipeline and the number it restarted", async () => {
    const { result } = await run({ repo: "acme/api", number: 41 }, running);
    expect(result.repo).toBe("acme/api");
    expect(result.restartedNumber).toBe(41);
    expect(result.pipeline).toMatchObject({ number: 42, status: "running", event: "push", message: "fix: handle empty config", url: `${SERVER}repos/12/pipeline/42` });
  });

  it("takes only a repository and a number: event, deploy target and variables are refused, not passed on", () => {
    expect(restartPipelineInput.safeParse({ repo: "acme/api", number: 41 }).success).toBe(true);
    for (const extra of [{ event: "deployment" }, { deploy_to: "production" }, { deploy_task: "x" }, { variables: { A: "1" } }]) {
      expect(restartPipelineInput.strict().safeParse({ repo: "acme/api", number: 41, ...extra }).success).toBe(false);
    }
    expect(Object.keys(restartPipelineInput.shape).sort()).toEqual(["number", "repo"]);
  });

  it.each([0, -1, 1.5, "41"])("refuses the pipeline number %j", (number) => {
    expect(restartPipelineInput.safeParse({ repo: "acme/api", number }).success).toBe(false);
  });

  it("refuses a repository name that is not owner/name before any request", async () => {
    const fake = fakeSession({}, {}, {});
    await expect(restartPipeline.execute(fake.session, { repo: "acme/../x", number: 41 }, {} as never)).rejects.toMatchObject({ code: "invalid_input" });
    expect(fake.post).not.toHaveBeenCalled();
  });

  it("lets the session's typed failures through unchanged", async () => {
    const failure = new PontixError("auth_failed", "no push permission", { adapterId: "woodpecker", upstreamStatus: 403 });
    await expect(run({ repo: "acme/api", number: 41 }, failure)).rejects.toBe(failure);
  });

  it("names the permission and the not-found case in the messages it hands the session", async () => {
    const { postCalls } = await run({ repo: "acme/api", number: 41 }, running);
    expect(postCalls[0]?.options.forbidden).toMatch(/no push permission on acme\/api/);
    expect(postCalls[0]?.options.notFound).toMatch(/no pipeline number 41/);
  });

  it.each([[[]], [null], [{ number: "x" }], [{ status: "running" }], ["<html>"]])(
    "still reports success when the answer %j cannot be read, because the restart already happened",
    async (answer) => {
      const { result, post } = await run({ repo: "acme/api", number: 41 }, answer);
      expect(post).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ repo: "acme/api", restartedNumber: 41, pipeline: null });
      expect(result.note).toMatch(/restart was started/i);
      expect(result.note).toMatch(/do not restart it again/i);
    },
  );

  it("has no note when the new pipeline was read", async () => {
    expect((await run({ repo: "acme/api", number: 41 }, running)).result.note).toBeNull();
  });

  it("tells the caller in its description not to call it again after a failure it cannot be sure of", () => {
    expect(restartPipeline.description).toMatch(/do not call it again/i);
  });
});
