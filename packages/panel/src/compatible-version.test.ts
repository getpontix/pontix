import { describe, expect, it } from "vitest";
import { compatibleLatest, newestCompatible } from "./compatible-version.js";
import { UpdateChecker } from "./updates.js";

const peer = (range: string) => ({ peerDependencies: { "@pontix/core": range } });

describe("newestCompatible", () => {
  it("skips a newer release that needs a newer core than the image carries", () => {
    const versions = { "1.0.0": peer("^0.7.0"), "1.1.0": peer("^0.7.0"), "2.0.0": peer("^0.8.0") };
    expect(newestCompatible(versions, "0.7.2")).toBe("1.1.0");
  });

  it("takes the newest one when every release fits", () => {
    expect(newestCompatible({ "1.0.0": peer("^0.7.0"), "1.2.0": peer("^0.7.0") }, "0.7.0")).toBe("1.2.0");
  });

  it("ignores prereleases and answers null when nothing fits", () => {
    expect(newestCompatible({ "2.0.0-rc.1": peer("^0.7.0"), "1.0.0": peer("^0.9.0") }, "0.7.0")).toBeNull();
  });
});

describe("compatibleLatest", () => {
  const registry = (versions: Record<string, unknown>) =>
    new UpdateChecker({ fetch: (async () => new Response(JSON.stringify({ versions }), { status: 200 })) as never });

  it("asks the registry for the versions and picks the newest compatible one", async () => {
    const latest = compatibleLatest(registry({ "1.0.0": peer("^0.7.0"), "2.0.0": peer("^0.8.0") }), "0.7.1");
    expect(await latest("renfe")).toBe("1.0.0");
  });

  it("gives nothing when the registry fails or the image's core is unknown", async () => {
    const down = new UpdateChecker({ fetch: (async () => new Response("no", { status: 503 })) as never });
    expect(await compatibleLatest(down, "0.7.1")("renfe")).toBeNull();
    expect(await compatibleLatest(registry({ "1.0.0": peer("^0.7.0") }), undefined)("renfe")).toBeNull();
  });
});
