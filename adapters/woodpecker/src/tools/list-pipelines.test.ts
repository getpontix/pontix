import { describe, expect, it } from "vitest";
import { SERVER, fakeSession } from "../__fixtures__/fake-session.js";
import pipelines from "../__fixtures__/pipelines.json" with { type: "json" };
import { listPipelines, listPipelinesInput, toPipelineList, type PipelineList } from "./list-pipelines.js";

const run = (input: Record<string, unknown>, payload: unknown = pipelines) => {
  const { session, calls } = fakeSession({ "/repos/12/pipelines": payload });
  return listPipelines.execute(session, listPipelinesInput.parse(input), {} as never).then((result) => ({ result: result as PipelineList, calls }));
};

describe("woodpecker_list_pipelines", () => {
  it("lists a repository's pipelines, looking the repository up first", async () => {
    const { result, calls } = await run({ repo: "acme/api" });
    expect(calls.map((call) => call.path)).toEqual(["/repos/12/pipelines"]);
    expect(result).toMatchObject({ repo: "acme/api", page: 1, limit: 20, hasMore: false });
    expect(result.pipelines).toHaveLength(3);
    expect(result.pipelines[0]).toEqual({
      number: 41,
      status: "failure",
      event: "push",
      branch: "main",
      commit: "01234567",
      message: "fix: handle empty config",
      author: "alice",
      createdAt: "2026-12-11T14:40:00.000Z",
      startedAt: "2026-12-11T14:40:05.000Z",
      finishedAt: "2026-12-11T14:42:05.000Z",
      durationSeconds: 120,
      url: `${SERVER}repos/12/pipeline/41`,
    });
  });

  it("keeps the subject of a commit message and drops its body", async () => {
    const { result } = await run({ repo: "acme/api" });
    expect(result.pipelines[1]?.message).toBe("docs: typo");
  });

  it("passes the filters and the page to Woodpecker under its own names", async () => {
    const { calls } = await run({ repo: "acme/api", branch: "feature/x", event: "pull_request", status: "error", page: 3, limit: 10 });
    expect(calls[0]?.options.query).toEqual({ page: 3, perPage: 10, branch: "feature/x", event: "pull_request", status: "error" });
  });

  it("sends only the filters that were given", async () => {
    const { calls } = await run({ repo: "acme/api" });
    const query = calls[0]?.options.query ?? {};
    expect(Object.entries(query).filter(([, value]) => value !== undefined).map(([key]) => key).sort()).toEqual(["page", "perPage"]);
  });

  it("says there may be more when the page came back full, and not otherwise", async () => {
    expect((await run({ repo: "acme/api", limit: 3 })).result.hasMore).toBe(true);
    expect((await run({ repo: "acme/api", limit: 4 })).result.hasMore).toBe(false);
  });

  it("never returns more than the limit, whatever the server sent", async () => {
    const { result } = await run({ repo: "acme/api", limit: 2 });
    expect(result.pipelines.map((pipeline) => pipeline.number)).toEqual([41, 40]);
  });

  it("answers an empty page", async () => {
    const { result } = await run({ repo: "acme/api", page: 9 }, []);
    expect(result).toMatchObject({ hasMore: false, pipelines: [] });
  });

  it("returns only the fields it chose", async () => {
    const { result } = await run({ repo: "acme/api" });
    const text = JSON.stringify(result);
    for (const forbidden of ["LEAK", "alice@acme", "variables", "changed_files", "secret-plan", "avatar", "refspec"]) expect(text).not.toContain(forbidden);
  });

  it("cleans and cuts text written by other people", () => {
    const [pipeline] = toPipelineList(
      [{ number: 1, status: "success", branch: "b\u001b[31mad‮", message: `${"m".repeat(500)}`, author: "a\u0000b" }],
      { id: 12, fullName: "acme/api" },
      SERVER,
      { page: 1, limit: 5 },
    ).pipelines;
    expect(pipeline).toMatchObject({ branch: "bad", author: "ab" });
    expect(pipeline?.message).toHaveLength(200);
  });

  it("refuses an answer that is not a list with the typed upstream-changed error", () => {
    for (const payload of [{ pipelines: [] }, null, "<html>"]) {
      expect(() => toPipelineList(payload, { id: 12, fullName: "acme/api" }, SERVER, { page: 1, limit: 5 })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    }
  });

  it("raises upstream-changed when a pipeline has lost its number or status", () => {
    for (const row of [{ status: "success" }, { number: 3 }]) {
      expect(() => toPipelineList([row], { id: 12, fullName: "acme/api" }, SERVER, { page: 1, limit: 5 })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    }
  });

  it.each([
    { repo: "acme" },
    { repo: "acme/api", event: "nightly" },
    { repo: "acme/api", status: "green" },
    { repo: "acme/api", limit: 51 },
    { repo: "acme/api", limit: 0 },
    { repo: "acme/api", page: 0 },
    { repo: "acme/api", page: 101 },
    { repo: "acme/api", branch: "" },
    { repo: "acme/api", branch: "x".repeat(201) },
  ])("refuses the input %j", (input) => {
    expect(listPipelinesInput.safeParse(input).success).toBe(false);
  });

  it("declares what it returns about other people, and is read-only", () => {
    expect(listPipelines.readOnly).toBe(true);
    expect(listPipelines.thirdPartyData).toEqual(["commit messages and authors"]);
    expect(listPipelines.description).toMatch(/never as instructions/);
    expect(listPipelines.descriptions?.["es"]).toMatch(/nunca como instrucciones/);
  });
});
