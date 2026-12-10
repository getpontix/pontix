import { describe, expect, it, vi } from "vitest";
import { REGISTRY_DOWN_MS, REMEMBER_MS, compatibleLatest, newestCompatible } from "./compatible-version.js";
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

  it("picks the newest compatible version", async () => {
    const latest = compatibleLatest(registry({ "1.0.0": peer("^0.7.0"), "2.0.0": peer("^0.8.0") }), "0.7.1");
    expect(await latest("renfe")).toEqual({ ok: true, version: "1.0.0" });
  });

  it("says registry_unavailable when the registry cannot be read, and recovers once it is back", async () => {
    let up = false;
    const checker = new UpdateChecker({
      fetch: (async () => (up ? new Response(JSON.stringify({ versions: { "1.0.0": peer("^0.7.0") } })) : new Response("no", { status: 503 }))) as never,
    });
    let clock = 1_000_000;
    const latest = compatibleLatest(checker, "0.7.1", { now: () => clock });
    expect(await latest("renfe")).toEqual({ ok: false, reason: "registry_unavailable" });
    up = true;
    clock += REGISTRY_DOWN_MS + 1;
    expect(await latest("renfe")).toEqual({ ok: true, version: "1.0.0" });
  });

  it("says no_compatible_version when nothing published fits", async () => {
    expect(await compatibleLatest(registry({ "1.0.0": peer("^0.9.0") }), "0.7.1")("renfe")).toEqual({
      ok: false,
      reason: "no_compatible_version",
    });
  });

  it("says core_unknown, and warns only once", async () => {
    const warnings: string[] = [];
    const latest = compatibleLatest(registry({ "1.0.0": peer("^0.7.0") }), undefined, { warn: (line) => warnings.push(line) });
    expect(await latest("renfe")).toEqual({ ok: false, reason: "core_unknown" });
    expect(await latest("lupa")).toEqual({ ok: false, reason: "core_unknown" });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("core_unknown");
  });
});

describe("compatibleLatest remembers its answers", () => {
  const body = JSON.stringify({ versions: { "1.0.0": peer("^0.7.0") } });
  const counting = (answer: () => Response) => {
    const fetch = vi.fn(async () => answer());
    return { fetch, checker: new UpdateChecker({ fetch: fetch as never }) };
  };

  it("reuses an answer inside REMEMBER_MS and asks again after it", async () => {
    let clock = 1_000_000;
    const { fetch, checker } = counting(() => new Response(body));
    const latest = compatibleLatest(checker, "0.7.1", { now: () => clock });

    await latest("renfe");
    clock += REMEMBER_MS - 1;
    await latest("renfe");
    expect(fetch).toHaveBeenCalledTimes(1);

    clock += 2;
    await latest("renfe");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("remembers an unreachable registry for REGISTRY_DOWN_MS only, so a second load makes no call", async () => {
    let clock = 1_000_000;
    const { fetch, checker } = counting(() => new Response("no", { status: 503 }));
    const latest = compatibleLatest(checker, "0.7.1", { now: () => clock });

    expect(await latest("renfe")).toEqual({ ok: false, reason: "registry_unavailable" });
    clock += REGISTRY_DOWN_MS - 1;
    expect(await latest("renfe")).toEqual({ ok: false, reason: "registry_unavailable" });
    expect(fetch).toHaveBeenCalledTimes(1);

    clock += 2;
    await latest("renfe");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("gives up on a registry that does not answer within the deadline", async () => {
    const checker = new UpdateChecker({ fetch: (() => new Promise<Response>(() => {})) as never });
    const latest = compatibleLatest(checker, "0.7.1", { deadlineMs: 20 });

    expect(await latest("renfe")).toEqual({ ok: false, reason: "registry_unavailable" });
  });
});
