import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ReleaseChecker,
  checkPontixUpdate,
  defaultManifestPath,
  packageOfDirectory,
  readInstalledVersions,
} from "./pontix-updates.js";

function release(tag: string, extra: Record<string, unknown> = {}) {
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    body: `notes for ${tag}`,
    html_url: `https://github.com/getpontix/pontix/releases/tag/${encodeURIComponent(tag)}`,
    published_at: "2026-12-01T10:00:00Z",
    ...extra,
  };
}

function checkerFor(payload: unknown, status = 200) {
  const fetcher = vi.fn(async () => new Response(JSON.stringify(payload), { status }));
  return { fetcher, checker: new ReleaseChecker({ fetch: fetcher as never }) };
}

const INSTALLED = { "@pontix/panel": "0.5.0", "@pontix/cli": "0.12.0" };

describe("packageOfDirectory", () => {
  it("maps manifest keys to package names", () => {
    expect(packageOfDirectory("packages/panel")).toBe("@pontix/panel");
    expect(packageOfDirectory("adapters/duin")).toBe("@pontix/adapter-duin");
    expect(packageOfDirectory("../etc")).toBeNull();
  });

  it("agrees with the package.json of every directory in the real manifest", () => {
    const manifestPath = defaultManifestPath();
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, string>;
    const root = join(manifestPath, "..");
    // "." is the image's own version (#91), not a package: the panel compares
    // packages against their releases and leaves the root out on purpose.
    expect(packageOfDirectory(".")).toBeNull();
    for (const directory of Object.keys(manifest).filter((entry) => entry !== ".")) {
      const name = (JSON.parse(readFileSync(join(root, directory, "package.json"), "utf8")) as { name: string }).name;
      expect(packageOfDirectory(directory)).toBe(name);
    }
  });
});

describe("readInstalledVersions", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pontix-manifest-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("reads the repository's own manifest", () => {
    expect(readInstalledVersions(defaultManifestPath())?.["@pontix/panel"]).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("is null when the file is missing, malformed or empty of usable entries", () => {
    expect(readInstalledVersions(join(dir, "absent.json"))).toBeNull();
    writeFileSync(join(dir, "bad.json"), "{nope");
    expect(readInstalledVersions(join(dir, "bad.json"))).toBeNull();
    writeFileSync(join(dir, "odd.json"), JSON.stringify({ "packages/panel": 5, "x/y": "1.0.0" }));
    expect(readInstalledVersions(join(dir, "odd.json"))).toBeNull();
  });
});

describe("ReleaseChecker", () => {
  it("asks GitHub once, politely, and caches the answer", async () => {
    const { fetcher, checker } = checkerFor([release("@pontix/panel@0.6.0")]);
    await checker.releases();
    await checker.releases();
    expect(fetcher).toHaveBeenCalledTimes(1);
    const calls = fetcher.mock.calls as unknown as [string, RequestInit][];
    expect(calls[0]?.[0]).toBe("https://api.github.com/repos/getpontix/pontix/releases?per_page=100");
    expect(calls[0]?.[1].headers).toEqual({ accept: "application/vnd.github+json", "user-agent": "pontix-panel" });
  });

  it("ignores drafts, prereleases and foreign or malformed tags", async () => {
    const { checker } = checkerFor([
      release("@pontix/panel@0.6.0", { draft: true }),
      release("@pontix/panel@0.7.0", { prerelease: true }),
      release("@pontix/panel@0.8.0-rc.1"),
      release("v1.0.0"),
      release("@evil/panel@9.9.9"),
      release("@pontix/panel@0.9.0"),
    ]);
    expect((await checker.releases())?.map((entry) => entry.version)).toEqual(["0.9.0"]);
  });

  it("remembers a failure for five minutes, then asks again", async () => {
    let now = 0;
    const fetcher = vi.fn(async () => new Response("", { status: 500 }));
    const checker = new ReleaseChecker({ fetch: fetcher as never, now: () => now });
    expect(await checker.releases()).toBeNull();
    now = 4 * 60_000;
    await checker.releases();
    expect(fetcher).toHaveBeenCalledTimes(1);
    now = 5 * 60_000 + 1;
    await checker.releases();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("remembers a good answer for fifteen minutes, then asks again", async () => {
    let now = 0;
    const fetcher = vi.fn(async () => new Response(JSON.stringify([release("@pontix/panel@0.6.0")])));
    const checker = new ReleaseChecker({ fetch: fetcher as never, now: () => now });
    await checker.releases();
    now = 14 * 60_000;
    await checker.releases();
    expect(fetcher).toHaveBeenCalledTimes(1);
    now = 15 * 60_000 + 1;
    await checker.releases();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("answers unknown on a network failure, on garbage and on an oversized response", async () => {
    expect(await new ReleaseChecker({ fetch: (async () => Promise.reject(new Error("offline"))) as never }).releases()).toBeNull();
    expect(await new ReleaseChecker({ fetch: (async () => new Response("not json")) as never }).releases()).toBeNull();
    expect(await new ReleaseChecker({ fetch: (async () => new Response("{}")) as never }).releases()).toBeNull();
    const huge = "[" + " ".repeat(2_000_001) + "]";
    expect(await new ReleaseChecker({ fetch: (async () => new Response(huge)) as never }).releases()).toBeNull();
  });

  it("bounds notes, strips control characters and keeps only repository links", async () => {
    const { checker } = checkerFor([
      release("@pontix/panel@0.6.0", { body: `a\u0000b\u001b${"x".repeat(20_000)}`, html_url: "https://evil.test/x" }),
    ]);
    const [only] = (await checker.releases()) ?? [];
    expect(only?.url).toBeNull();
    expect(only?.notes.startsWith("abxxx")).toBe(true);
    expect(only?.notes.length).toBeLessThanOrEqual(8 * 1024 + 1);
  });

  it("drops release-please's Dependencies section, nested list included", async () => {
    const body = [
      "## [0.12.1](https://github.com/getpontix/pontix/compare/cli-v0.12.0...cli-v0.12.1) (2026-12-06)",
      "",
      "### Bug Fixes",
      "",
      "* **cli:** make the npm install path work ([#60](https://github.com/getpontix/pontix/issues/60)) ([f8f5548](https://github.com/getpontix/pontix/commit/f8f5548))",
      "",
      "### Dependencies",
      "",
      "* The following workspace dependencies were updated",
      "  * dependencies",
      "    * @pontix/core bumped to 0.9.0",
      "    * @pontix/panel bumped to 0.6.0",
      "",
      "### Documentation",
      "",
      "* explain things",
    ].join("\n");
    const { checker } = checkerFor([release("@pontix/cli@0.12.1", { body })]);
    const notes = (await checker.releases())?.[0]?.notes ?? "";
    expect(notes).toContain("### Bug Fixes");
    expect(notes).toContain("make the npm install path work");
    expect(notes).toContain("### Documentation");
    expect(notes).not.toContain("Dependencies");
    expect(notes).not.toContain("bumped to");
    expect(notes).not.toContain("workspace dependencies");
  });

  it("leaves empty notes when only Dependencies was there, and keeps the release", async () => {
    const body = "### Dependencies\n\n* The following workspace dependencies were updated\n  * dependencies\n    * @pontix/core bumped to 0.9.0";
    const { checker } = checkerFor([release("@pontix/cli@0.12.1", { body })]);
    const releases = await checker.releases();
    expect(releases).toHaveLength(1);
    expect(releases?.[0]?.notes).toBe("");
  });

  it("keeps markup in notes as the inert text it arrived as", async () => {
    const body = '<script>alert(1)</script><img src=x onerror=alert(1)>';
    const { checker } = checkerFor([release("@pontix/panel@0.6.0", { body })]);
    expect((await checker.releases())?.[0]?.notes).toBe(body);
  });
});

describe("checkPontixUpdate", () => {
  it("makes no request at all when the check is off", async () => {
    const answer = await checkPontixUpdate({ checker: null, installed: INSTALLED, container: true });
    expect(answer).toEqual({ enabled: false, install: "docker", state: "unknown", key: null, releases: [] });
  });

  it("is unknown without a manifest, and does not ask GitHub", async () => {
    const { fetcher, checker } = checkerFor([release("@pontix/panel@0.6.0")]);
    const answer = await checkPontixUpdate({ checker, installed: null, container: false });
    expect(answer.state).toBe("unknown");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("is unknown when GitHub fails", async () => {
    const { checker } = checkerFor({}, 403);
    expect((await checkPontixUpdate({ checker, installed: INSTALLED, container: false })).state).toBe("unknown");
  });

  it("is current when the latest releases equal what is installed", async () => {
    const { checker } = checkerFor([release("@pontix/panel@0.5.0"), release("@pontix/cli@0.12.0"), release("@pontix/panel@0.4.0")]);
    const answer = await checkPontixUpdate({ checker, installed: INSTALLED, container: false });
    expect(answer).toMatchObject({ enabled: true, state: "current", key: null, releases: [] });
  });

  it("offers the newer package with its notes and leaves the others out", async () => {
    const { checker } = checkerFor([
      release("@pontix/panel@0.5.0"),
      release("@pontix/cli@0.12.1", { published_at: "2026-12-05T00:00:00Z" }),
      release("@pontix/cli@0.13.0", { published_at: "2026-12-06T00:00:00Z" }),
      release("@pontix/adapter-duin@9.0.0"),
    ]);
    const answer = await checkPontixUpdate({ checker, installed: INSTALLED, container: true });
    expect(answer.state).toBe("available");
    expect(answer.install).toBe("docker");
    expect(answer.releases.map((entry) => `${entry.package}@${entry.version}`)).toEqual([
      "@pontix/cli@0.13.0",
      "@pontix/cli@0.12.1",
    ]);
    expect(answer.releases[0]?.notes).toBe("notes for @pontix/cli@0.13.0");
    expect(answer.key).toBe("@pontix/cli@0.13.0");
  });

  it("lists at most twenty releases", async () => {
    const many = Array.from({ length: 40 }, (_, index) => release(`@pontix/panel@0.6.${index}`));
    const { checker } = checkerFor(many);
    expect((await checkPontixUpdate({ checker, installed: INSTALLED, container: false })).releases).toHaveLength(20);
  });
});
