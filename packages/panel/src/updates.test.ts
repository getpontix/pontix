import { describe, expect, it, vi } from "vitest";
import { UpdateChecker, checkUpdates, compareVersions } from "./updates.js";

/** A registry that answers `latest`, and remembers what it was asked. */
function registry(latest: unknown, init: { ok?: boolean } = {}) {
  const fetcher = vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({ "dist-tags": { latest } }), { status: init.ok === false ? 500 : 200 }),
  );
  return fetcher;
}

const checker = (fetcher: ReturnType<typeof registry>, now = () => 0) =>
  new UpdateChecker({ fetch: fetcher as unknown as typeof fetch, now });

describe("comparing versions", () => {
  it("orders releases numerically, not as text", () => {
    expect(compareVersions("0.9.0", "0.10.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("2.0.0", "1.9.9")).toBeGreaterThan(0);
  });

  it("puts a prerelease below its release and below every later release", () => {
    expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("0.0.0-stage", "0.1.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0-rc.2", "1.0.0-rc.10")).toBeLessThan(0);
  });

  it("answers null for what is not semver", () => {
    expect(compareVersions("latest", "1.0.0")).toBeNull();
  });
});

describe("the registry client", () => {
  it("asks for abbreviated metadata of the scoped name, encoded", async () => {
    const fetcher = registry("0.2.0");
    await checker(fetcher).latest("@pontix/adapter-gcal");

    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://registry.npmjs.org/@pontix%2fadapter-gcal");
    expect((init.headers as Record<string, string>)["accept"]).toBe("application/vnd.npm.install-v1+json");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("never fetches a package that is not an official connector", async () => {
    const fetcher = registry("9.9.9");
    const client = checker(fetcher);

    for (const name of ["left-pad", "@evil/adapter-x", "@pontix/core", "@pontix/adapter-X", "@pontix/adapter-a/../b", ""]) {
      expect(await client.latest(name)).toBeNull();
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("ignores a prerelease under latest", async () => {
    expect(await checker(registry("0.0.0-stage")).latest("@pontix/adapter-gcal")).toBeNull();
  });

  it("ignores a latest that is not semver", async () => {
    expect(await checker(registry("../../x")).latest("@pontix/adapter-gcal")).toBeNull();
    expect(await checker(registry(42)).latest("@pontix/adapter-gcal")).toBeNull();
  });

  it("answers null on a registry error, a refused connection and a timeout", async () => {
    expect(await checker(registry("1.0.0", { ok: false })).latest("@pontix/adapter-gcal")).toBeNull();

    const offline = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await checker(offline as never).latest("@pontix/adapter-gcal")).toBeNull();

    // A server that never answers: the abort signal is what ends the wait.
    const hanging = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const slow = new UpdateChecker({ fetch: hanging as never, timeoutMs: 20 });
    expect(await slow.latest("@pontix/adapter-gcal")).toBeNull();
  });

  it("remembers an answer for an hour and a failure for five minutes", async () => {
    let clock = 0;
    const fetcher = registry("0.2.0");
    const client = checker(fetcher, () => clock);

    await client.latest("@pontix/adapter-gcal");
    await client.latest("@pontix/adapter-gcal");
    expect(fetcher).toHaveBeenCalledTimes(1);

    clock = 61 * 60 * 1000;
    await client.latest("@pontix/adapter-gcal");
    expect(fetcher).toHaveBeenCalledTimes(2);

    const failing = registry("1.0.0", { ok: false });
    const failed = checker(failing, () => clock);
    await failed.latest("@pontix/adapter-gcal");
    await failed.latest("@pontix/adapter-gcal");
    expect(failing).toHaveBeenCalledTimes(1);
    clock += 6 * 60 * 1000;
    await failed.latest("@pontix/adapter-gcal");
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it("shares one request between simultaneous callers", async () => {
    const fetcher = registry("0.2.0");
    const client = checker(fetcher);
    await Promise.all([client.latest("@pontix/adapter-gcal"), client.latest("@pontix/adapter-gcal")]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("checking every module", () => {
  const modules = [
    { id: "newer", package: "@pontix/adapter-newer", version: "0.1.0" },
    { id: "same", package: "@pontix/adapter-same", version: "0.2.0" },
    { id: "ahead", package: "@pontix/adapter-ahead", version: "0.3.0" },
    { id: "unversioned", package: "@pontix/adapter-unversioned" },
    { id: "foreign", package: "left-pad", version: "1.0.0" },
    { id: "nopackage" },
  ];

  it("flags only a registry version that is ahead of the installed one", async () => {
    const fetcher = registry("0.2.0");
    const result = await checkUpdates(modules, checker(fetcher));

    expect(result["newer"]).toEqual({ latest: "0.2.0", updateAvailable: true });
    expect(result["same"]).toEqual({ latest: "0.2.0", updateAvailable: false });
    expect(result["ahead"]).toEqual({ latest: "0.2.0", updateAvailable: false });
    expect(result["unversioned"]).toEqual({ latest: "0.2.0", updateAvailable: false });
    // Not official, or no package named: nothing is asked and nothing is said.
    expect(result).not.toHaveProperty("foreign");
    expect(result).not.toHaveProperty("nopackage");
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("never offers a prerelease over a release", async () => {
    const result = await checkUpdates(modules.slice(0, 1), checker(registry("0.0.0-stage")));
    expect(result["newer"]).toEqual({ latest: null, updateAvailable: false });
  });
});
