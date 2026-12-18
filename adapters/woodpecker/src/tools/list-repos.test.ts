import { describe, expect, it } from "vitest";
import { SERVER, fakeSession } from "../__fixtures__/fake-session.js";
import repos from "../__fixtures__/repos.json" with { type: "json" };
import { listRepos, listReposInput, toRepoList, type RepoList } from "./list-repos.js";

const run = (input: Record<string, unknown> = {}, payload: unknown = repos) => {
  const { session, calls } = fakeSession({ "/user/repos": payload });
  return listRepos.execute(session, listReposInput.parse(input), {} as never).then((result) => ({ result: result as RepoList, calls }));
};

describe("woodpecker_list_repos", () => {
  it("lists the active repositories with their latest pipeline", async () => {
    const { result, calls } = await run();
    expect(calls.map((call) => call.path)).toEqual(["/user/repos"]);
    expect(result).toMatchObject({ total: 3, returned: 3, truncated: false });
    expect(result.repos[0]).toEqual({
      fullName: "acme/api",
      defaultBranch: "main",
      private: false,
      url: `${SERVER}repos/12`,
      lastPipeline: {
        number: 41,
        status: "failure",
        event: "push",
        branch: "main",
        createdAt: "2026-12-11T14:40:00.000Z",
        finishedAt: "2026-12-11T14:42:05.000Z",
        url: `${SERVER}repos/12/pipeline/41`,
      },
    });
    expect(result.repos[1]).toMatchObject({ fullName: "acme/web", private: true, lastPipeline: { number: 77, status: "success" } });
  });

  it("reports a repository that never ran a pipeline as having none", async () => {
    const { result } = await run();
    expect(result.repos[2]).toMatchObject({ fullName: "acme/docs", lastPipeline: null });
  });

  it("filters by name, ignoring case", async () => {
    const { result } = await run({ filter: "ACME/W" });
    expect(result.repos.map((repo) => repo.fullName)).toEqual(["acme/web"]);
    expect(result).toMatchObject({ total: 1, returned: 1 });
  });

  it("cuts the list to the limit and says how many matched", async () => {
    const { result } = await run({ limit: 2 });
    expect(result).toMatchObject({ total: 3, returned: 2, truncated: true });
  });

  it("answers an empty list for a server with no active repositories", async () => {
    const { result } = await run({}, []);
    expect(result).toEqual({ total: 0, returned: 0, truncated: false, repos: [] });
  });

  it("returns no field it was not told to choose, and nothing credential-shaped", async () => {
    const { result } = await run();
    const text = JSON.stringify(result);
    for (const forbidden of ["LEAK", "clone", "hash", "avatar", "forge.example", "config_file", "netrc", "trusted", "webhook"]) expect(text).not.toContain(forbidden);
  });

  it("raises upstream-changed when a repository has lost its name", () => {
    expect(() => toRepoList([{ id: 1 }], SERVER, { limit: 5 })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });

  it.each([{ id: 0 }, { id: -3 }, { id: 1.5 }, { id: null }, { id: "abc" }, {}])("raises upstream-changed for a repository whose id is %j, instead of building an address from it", (id) => {
    expect(() => toRepoList([{ ...id, full_name: "a/b" }], SERVER, { limit: 5 })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });

  it("refuses an answer that is not a list with the typed upstream-changed error", () => {
    for (const payload of [{ repos: [] }, null, "<html>", 3]) {
      expect(() => toRepoList(payload, SERVER, { limit: 5 })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    }
  });

  it("raises upstream-changed for a last pipeline that lost its number or status, and does not read it as never run", () => {
    for (const last of [{ status: "success" }, { number: 3 }, {}]) {
      expect(() => toRepoList([{ id: 1, full_name: "a/b", last_pipeline: last }], SERVER, { limit: 5 })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    }
    for (const last of [undefined, null]) {
      expect(toRepoList([{ id: 1, full_name: "a/b", last_pipeline: last }], SERVER, { limit: 5 }).repos[0]?.lastPipeline).toBeNull();
    }
  });

  it.each([0, 201, 1.5])("refuses the limit %s", (limit) => {
    expect(listReposInput.safeParse({ limit }).success).toBe(false);
  });

  it("is read-only and needs no third-party opt-in, since it returns no commit text or author", () => {
    expect(listRepos.readOnly).toBe(true);
    expect(listRepos.thirdPartyData).toBeUndefined();
    expect(listRepos.descriptions?.["es"]).toBeTruthy();
  });
});
