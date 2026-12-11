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

/** A registry that serves a scope search and each package's `latest` manifest. */
function scope(
  search: readonly string[],
  manifests: Record<string, unknown>,
  options: { searchStatus?: number } = {},
) {
  return vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/-/v1/search")) {
      return new Response(
        JSON.stringify({ objects: search.map((name) => ({ package: { name, version: "9.9.9" } })) }),
        { status: options.searchStatus ?? 200 },
      );
    }
    const name = decodeURIComponent(url.replace("https://registry.npmjs.org/", "").replace(/\/latest$/, ""));
    const manifest = manifests[name];
    return manifest === undefined
      ? new Response("{}", { status: 404 })
      : new Response(JSON.stringify(manifest), { status: 200 });
  });
}

const manifest = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  version: "0.2.0",
  description: `${name} connector`,
  ...extra,
});

describe("listing the official connectors", () => {
  it("searches by the adapter keyword and reads each official package's latest manifest", async () => {
    const fetcher = scope(["@pontix/adapter-gcal"], {
      "@pontix/adapter-gcal": manifest("@pontix/adapter-gcal", {
        pontix: { displayName: "Google Calendar", category: "calendar" },
      }),
    });

    expect(await checker(fetcher).listOfficial()).toEqual([
      {
        id: "gcal",
        package: "@pontix/adapter-gcal",
        version: "0.2.0",
        description: "@pontix/adapter-gcal connector",
        displayName: "Google Calendar",
        category: "calendar",
      },
    ]);

    const urls = fetcher.mock.calls.map(([url]) => String(url));
    expect(urls).toEqual([
      "https://registry.npmjs.org/-/v1/search?text=keywords:pontix-adapter&size=250&from=0",
      "https://registry.npmjs.org/@pontix%2fadapter-gcal/latest",
    ]);
  });

  it("reads pontix.descriptions, keeping only well-formed entries", async () => {
    const fetcher = scope(["@pontix/adapter-gcal", "@pontix/adapter-duin"], {
      "@pontix/adapter-gcal": manifest("@pontix/adapter-gcal", {
        pontix: { descriptions: { en: "Your calendar.", es: "Tu calendario.", ES: "bad", fr: "  " } },
      }),
      "@pontix/adapter-duin": manifest("@pontix/adapter-duin", { pontix: { descriptions: "not an object" } }),
    });

    const listed = (await checker(fetcher).listOfficial()) ?? [];
    const gcal = listed.find((c) => c.id === "gcal");
    const duin = listed.find((c) => c.id === "duin");
    expect(gcal?.descriptions).toEqual({ en: "Your calendar.", es: "Tu calendario." });
    expect(duin).not.toHaveProperty("descriptions");
  });

  it("answers unknown, not an empty catalog, when the search finds nothing at all", async () => {
    // What npm's index did for scope:pontix: a 200 with no objects. Read as
    // "no official connectors", it emptied the catalog of everything not installed.
    const fetcher = scope([], {});
    expect(await checker(fetcher).listOfficial()).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("reads past a page that other people's packages filled", async () => {
    // The keyword is open: a full first page of strangers must not hide ours.
    const strangers = Array.from({ length: 250 }, (_, i) => ({ package: { name: `stranger-${i}` } }));
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/-/v1/search")) {
        const objects = url.endsWith("&from=0") ? strangers : [{ package: { name: "@pontix/adapter-gcal" } }];
        return new Response(JSON.stringify({ objects }), { status: 200 });
      }
      return new Response(JSON.stringify(manifest("@pontix/adapter-gcal")), { status: 200 });
    });

    expect((await checker(fetcher).listOfficial())?.map((c) => c.id)).toEqual(["gcal"]);
    const searches = fetcher.mock.calls.map(([url]) => String(url)).filter((url) => url.includes("/-/v1/search"));
    expect(searches.map((url) => new URL(url).searchParams.get("from"))).toEqual(["0", "250"]);
  });

  it("answers unknown when a later page cannot be read, never a partial catalog", async () => {
    const strangers = Array.from({ length: 250 }, (_, i) => ({ package: { name: `stranger-${i}` } }));
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("&from=0")) {
        return new Response(JSON.stringify({ objects: [{ package: { name: "@pontix/adapter-gcal" } }, ...strangers.slice(1)] }));
      }
      return new Response("not json", { status: 503 });
    });

    expect(await checker(fetcher).listOfficial()).toBeNull();
  });

  it("keeps pontix.icon only when it is a URL the panel may fetch", async () => {
    const names = ["@pontix/adapter-a", "@pontix/adapter-b", "@pontix/adapter-c"];
    const good = "https://example.test/icon.png";
    const fetcher = scope(names, {
      "@pontix/adapter-a": manifest("@pontix/adapter-a", { pontix: { icon: good } }),
      "@pontix/adapter-b": manifest("@pontix/adapter-b", { pontix: { icon: "https://example.test/icon.svg" } }),
      "@pontix/adapter-c": manifest("@pontix/adapter-c", { pontix: { icon: "http://example.test/icon.png" } }),
    });

    const listed = await checker(fetcher).listOfficial();

    expect(listed?.[0]?.icon).toBe(good);
    expect(listed?.[1]).not.toHaveProperty("icon");
    expect(listed?.[2]).not.toHaveProperty("icon");
  });

  it("keeps pontix.browserOrigins only when it is a valid declaration", async () => {
    const names = ["@pontix/adapter-a", "@pontix/adapter-b", "@pontix/adapter-c"];
    const fetcher = scope(names, {
      "@pontix/adapter-a": manifest("@pontix/adapter-a", { pontix: { browserOrigins: ["https://www.example.test"] } }),
      "@pontix/adapter-b": manifest("@pontix/adapter-b", { pontix: { browserOrigins: ["http://www.example.test"] } }),
      "@pontix/adapter-c": manifest("@pontix/adapter-c", { pontix: { browserOrigins: "https://www.example.test" } }),
    });

    const listed = await checker(fetcher).listOfficial();

    expect(listed?.[0]?.browserOrigins).toEqual(["https://www.example.test"]);
    expect(listed?.[1]).not.toHaveProperty("browserOrigins");
    expect(listed?.[2]).not.toHaveProperty("browserOrigins");
  });

  it("drops every name that is not an official connector, and never fetches it", async () => {
    const official = "@pontix/adapter-gcal";
    const fetcher = scope(
      [official, "@pontix/cli", "@pontix/core", "@evil/adapter-x", "@pontix/adapter-UPPER", "@pontix/adapter-a/../b", "left-pad"],
      { [official]: manifest(official) },
    );

    const listed = await checker(fetcher).listOfficial();

    expect(listed?.map((entry) => entry.package)).toEqual([official]);
    // One search and one manifest: nothing else was asked for.
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("leaves out metadata that is absent or malformed without dropping the entry", async () => {
    const names = ["@pontix/adapter-a", "@pontix/adapter-b", "@pontix/adapter-c", "@pontix/adapter-d"];
    const fetcher = scope(names, {
      "@pontix/adapter-a": manifest("@pontix/adapter-a"),
      "@pontix/adapter-b": manifest("@pontix/adapter-b", { pontix: "Wallapop" }),
      "@pontix/adapter-c": manifest("@pontix/adapter-c", { pontix: { displayName: 7, category: "Not A Slug" } }),
      "@pontix/adapter-d": manifest("@pontix/adapter-d", {
        pontix: { displayName: "ok\u0007bell", category: "marketplace" },
      }),
    });

    const listed = await checker(fetcher).listOfficial();

    expect(listed).toHaveLength(4);
    expect(listed?.[0]).not.toHaveProperty("displayName");
    expect(listed?.[0]).not.toHaveProperty("category");
    expect(listed?.[1]).not.toHaveProperty("displayName");
    expect(listed?.[2]).not.toHaveProperty("displayName");
    expect(listed?.[2]).not.toHaveProperty("category");
    // Each field stands alone: a bad name does not cost the good category.
    expect(listed?.[3]).not.toHaveProperty("displayName");
    expect(listed?.[3]?.category).toBe("marketplace");
  });

  it("drops an entry whose latest is a prerelease, not a release, or another package", async () => {
    const fetcher = scope(
      ["@pontix/adapter-ok", "@pontix/adapter-pre", "@pontix/adapter-junk", "@pontix/adapter-swap", "@pontix/adapter-gone"],
      {
        "@pontix/adapter-ok": manifest("@pontix/adapter-ok"),
        "@pontix/adapter-pre": manifest("@pontix/adapter-pre", { version: "1.0.0-rc.1" }),
        "@pontix/adapter-junk": manifest("@pontix/adapter-junk", { version: "../../x" }),
        "@pontix/adapter-swap": manifest("@pontix/adapter-other"),
      },
    );

    expect((await checker(fetcher).listOfficial())?.map((entry) => entry.id)).toEqual(["ok"]);
  });

  it("answers null when the search fails, is offline, is malformed or times out", async () => {
    expect(await checker(scope([], {}, { searchStatus: 500 })).listOfficial()).toBeNull();

    const offline = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await checker(offline as never).listOfficial()).toBeNull();

    const malformed = vi.fn(async () => new Response(JSON.stringify({ objects: "no" })));
    expect(await checker(malformed as never).listOfficial()).toBeNull();

    const hanging = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    expect(await new UpdateChecker({ fetch: hanging as never, timeoutMs: 20 }).listOfficial()).toBeNull();
  });

  it("answers null, not an empty list, when no manifest could be read", async () => {
    const fetcher = scope(["@pontix/adapter-a"], {});
    expect(await checker(fetcher).listOfficial()).toBeNull();
  });

  it("answers unknown when the hits hold nothing official, whoever carries the keyword", async () => {
    // Anyone can tag a package pontix-adapter. Hits that are all someone
    // else's say the index is not finding ours, not that there are none.
    const fetcher = scope(["@pontix/cli", "pontix-adapter-evil", "@evil/adapter-gcal"], {});
    expect(await checker(fetcher).listOfficial()).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("remembers a listing for an hour and a failure for five minutes", async () => {
    let clock = 0;
    const fetcher = scope(["@pontix/adapter-a"], { "@pontix/adapter-a": manifest("@pontix/adapter-a") });
    const client = checker(fetcher, () => clock);

    await client.listOfficial();
    await client.listOfficial();
    expect(fetcher).toHaveBeenCalledTimes(2);

    clock = 61 * 60 * 1000;
    await client.listOfficial();
    expect(fetcher).toHaveBeenCalledTimes(4);

    const failing = scope([], {}, { searchStatus: 503 });
    const failed = checker(failing, () => clock);
    await failed.listOfficial();
    await failed.listOfficial();
    expect(failing).toHaveBeenCalledTimes(1);
    clock += 6 * 60 * 1000;
    await failed.listOfficial();
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it("shares one listing between simultaneous callers", async () => {
    const fetcher = scope(["@pontix/adapter-a"], { "@pontix/adapter-a": manifest("@pontix/adapter-a") });
    const client = checker(fetcher);

    const [first, second] = await Promise.all([client.listOfficial(), client.listOfficial()]);

    expect(first).toEqual(second);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("lists at most 100 connectors and reads at most 6 manifests at once", async () => {
    const names = Array.from({ length: 130 }, (_unused, index) => `@pontix/adapter-c${String(index).padStart(3, "0")}`);
    let active = 0;
    let peak = 0;
    const fetcher = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/-/v1/search")) {
        return new Response(JSON.stringify({ objects: names.map((name) => ({ package: { name } })) }));
      }
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      const name = decodeURIComponent(url.replace("https://registry.npmjs.org/", "").replace(/\/latest$/, ""));
      return new Response(JSON.stringify(manifest(name)));
    });

    const listed = await checker(fetcher as never).listOfficial();

    expect(listed).toHaveLength(100);
    expect(peak).toBeLessThanOrEqual(6);
    expect(peak).toBeGreaterThan(1);
  });

  it("feeds the versions it learned to latest() without another request", async () => {
    const fetcher = scope(["@pontix/adapter-a"], { "@pontix/adapter-a": manifest("@pontix/adapter-a") });
    const client = checker(fetcher);

    await client.listOfficial();
    fetcher.mockClear();

    expect(await client.latest("@pontix/adapter-a")).toBe("0.2.0");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
