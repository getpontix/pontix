import { describe, expect, it } from "vitest";
import adapter from "./index.js";

describe("the InfoJobs manifest", () => {
  it("is a private API, in Spain, verified against a real anonymous capture", () => {
    expect(adapter.id).toBe("infojobs");
    expect(adapter.sourceKind).toBe("private_api");
    expect(adapter.category).toBe("other");
    expect(adapter.country).toBe("ES");
    expect(adapter.verifiedAt).toBe("2026-12-06");
  });

  it("asks for no credentials at all", () => {
    expect(adapter.credentials.fields).toEqual([]);
    expect(adapter.oauth).toBeUndefined();
  });

  it("offers only reads", () => {
    expect(adapter.tools.length).toBeGreaterThan(0);
    expect(adapter.tools.every((tool) => tool.readOnly)).toBe(true);
  });
});
