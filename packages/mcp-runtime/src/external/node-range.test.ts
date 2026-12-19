import { describe, expect, it } from "vitest";
import { nodeRangeAllows } from "./node-range.js";

describe("nodeRangeAllows", () => {
  it.each([
    [">=24", "22.22.1", false],
    [">=24", "24.0.0", true],
    [">=24", "25.1.0", true],
    [">=20", "22.22.1", true],
    [">=20.19.0", "20.18.9", false],
    [">=20.19.0", "20.19.0", true],
    [">= 20", "22.22.1", true],
    [">20", "20.9.0", false],
    [">20", "21.0.0", true],
    ["<23", "22.22.1", true],
    ["<=22", "22.22.1", true],
    ["<=22", "23.0.0", false],
    ["^20", "22.22.1", false],
    ["^20", "20.5.0", true],
    ["^20.1.0", "20.0.9", false],
    ["^0.2.3", "0.2.9", true],
    ["^0.2.3", "0.3.0", false],
    ["~20.1", "20.1.9", true],
    ["~20.1", "20.2.0", false],
    ["22", "22.22.1", true],
    ["22.x", "22.1.0", true],
    ["22.22.1", "22.22.2", false],
    ["*", "22.22.1", true],
    ["", "22.22.1", true],
    [">=18 <22", "22.22.1", false],
    [">=18 <23", "22.22.1", true],
    ["^18.18.0 || ^20.9.0 || >=22.0.0", "22.22.1", true],
    ["^18 || ^20", "22.22.1", false],
    [">=24 || ^20.19.0", "20.19.5", true],
  ])("%s with Node %s is %s", (range, version, expected) => {
    expect(nodeRangeAllows(range, version)).toBe(expected);
  });

  it("reads a version with a leading v or a pre-release tag as its numbers", () => {
    expect(nodeRangeAllows(">=22", "v22.1.0")).toBe(true);
    expect(nodeRangeAllows(">=22", "22.1.0-nightly")).toBe(true);
  });

  it.each(["18 - 20", "lts/*", ">=abc", "^", ">=20 <=", "latest"])("does not guess at %s", (range) => {
    expect(nodeRangeAllows(range, "22.22.1")).toBeUndefined();
  });

  it("does not guess at a version it cannot read", () => {
    expect(nodeRangeAllows(">=20", "not-a-version")).toBeUndefined();
  });
});
