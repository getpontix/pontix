import { describe, expect, it } from "vitest";
import { repoName, splitRepo } from "./repo-name.js";

describe("splitRepo", () => {
  it("splits owner/name, allowing dots, dashes and underscores", () => {
    expect(splitRepo("acme/api")).toEqual(["acme", "api"]);
    expect(splitRepo("my-org.x/repo_1.git")).toEqual(["my-org.x", "repo_1.git"]);
  });

  it.each([".", "..", "./api", "../api", "acme/.", "acme/..", "./.", "../..", "a/b/c", "acme", "", "/", "acme/", "/api", "a b/c", "a/%2e%2e", "a/b?x", "a/b#x", "é/x", `${"a".repeat(101)}/x`])(
    "refuses %j",
    (name) => {
      expect(() => splitRepo(name)).toThrowError(expect.objectContaining({ code: "invalid_input" }));
      expect(repoName.safeParse(name).success).toBe(false);
    },
  );

  it("accepts a name that merely contains dots", () => {
    expect(splitRepo("a.b/c..d")).toEqual(["a.b", "c..d"]);
  });
});
