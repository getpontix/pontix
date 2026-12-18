import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import adapter from "./index.js";

describe("the Woodpecker manifest", () => {
  it("is the official API, in the developer category, with no country and no verification date until a live run", () => {
    expect(adapter.id).toBe("woodpecker");
    expect(adapter.sourceKind).toBe("official_api");
    expect(adapter.category).toBe("developer");
    expect(adapter.country).toBeUndefined();
    expect(adapter.verifiedAt).toBeUndefined();
  });

  it("declares the server address, typed by the person, and a token only the sign-in sets", () => {
    const [serverUrl, token] = adapter.credentials.fields;
    expect(adapter.credentials.fields).toHaveLength(2);
    expect(serverUrl).toMatchObject({ name: "serverUrl", env: "PONTIX_WOODPECKER_SERVER_URL", kind: "serverUrl", secret: false, required: true });
    expect(serverUrl?.setBy).toBeUndefined();
    expect(token).toMatchObject({ name: "token", env: "PONTIX_WOODPECKER_TOKEN", secret: true, required: true, setBy: "login" });
  });

  it("signs in on the server's own CLI and API page and captures the token the page asks for, as plain text", () => {
    expect(adapter.browserLogin).toEqual({
      startUrl: { from: "serverUrl", path: "/user/cli-and-api" },
      capture: { method: "POST", path: "/api/user/token", body: "text", into: "token" },
    });
  });

  it("offers five tools: four read-only, and restart_pipeline as the only one that writes", () => {
    expect(adapter.tools.map((tool) => tool.name).sort()).toEqual(["get_pipeline", "list_pipelines", "list_repos", "restart_pipeline", "why_failed"]);
    expect(adapter.tools.filter((tool) => !tool.readOnly).map((tool) => tool.name)).toEqual(["restart_pipeline"]);
    // The runtime leaves a tool that is not read-only unregistered unless writes are allowed, and has no way to cache it.
    expect(adapter.tools.find((tool) => tool.name === "restart_pipeline")?.cacheTtlMs).toBeUndefined();
  });

  it("gives every tool a Spanish description", () => {
    for (const tool of adapter.tools) expect(tool.descriptions?.["es"], tool.name).toBeTruthy();
  });

  it("makes the operator opt in to every tool that returns commit text or build logs", () => {
    const needing = adapter.tools.filter((tool) => tool.thirdPartyData !== undefined).map((tool) => tool.name).sort();
    expect(needing).toEqual(["get_pipeline", "list_pipelines", "restart_pipeline", "why_failed"]);
  });

  it("sends no write verb outside the restart, and names no address of its own: every request goes to the person's server", () => {
    const root = dirname(fileURLToPath(import.meta.url));
    const files = [...readdirSync(root), ...readdirSync(join(root, "tools")).map((name) => join("tools", name))].filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    expect(files.length).toBeGreaterThan(8);
    for (const file of files) {
      const source = readFileSync(join(root, file), "utf8");
      // The manifest's `browserLogin.capture` names the POST the sign-in page makes; it is a response to listen for, not a request sent.
      // The session holds the one POST, and says so in its type: no other verb, and no other file builds a request.
      if (file !== "index.ts" && file !== "session.ts") expect(source, file).not.toMatch(/method:\s*"(POST|PUT|PATCH|DELETE)"/);
      if (file === "session.ts") {
        expect(source).not.toMatch(/"(PUT|PATCH|DELETE)"/);
        expect(source.match(/"POST"/g)?.length).toBe(2);
      }
      if (file !== "session.ts") expect(source, file).not.toMatch(/\.request\(/);
      // Links in comments and the manifest's homepage are fine; a URL a request could be built from is not.
      for (const [url] of source.matchAll(/https?:\/\/[^\s"'`)]+/g)) {
        expect(url, `${file} mentions ${url}`).toMatch(/^https:\/\/(woodpecker-ci\.org|pontix\.dev|ci\.example\.com|example\.com|github\.com\/woodpecker-ci)/);
      }
    }
  });
});

describe("read-only, by behaviour", () => {
  it("sends nothing but GET requests from every tool except restart, which sends one bare POST", async () => {
    const { RateLimiter } = await import("@pontix/core/adapter");
    const { vi } = await import("vitest");
    const fixture = (name: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "__fixtures__", name), "utf8");
    const answers: [RegExp, string][] = [
      [/\/api\/repos\/lookup\//, fixture("repo-lookup.json")],
      [/\/api\/user\/repos$/, fixture("repos.json")],
      [/\/api\/repos\/12\/logs\//, fixture("step-log.json")],
      [/\/api\/repos\/12\/pipelines\/41$/, fixture("pipeline-failed.json")],
      [/\/api\/repos\/12\/pipelines/, fixture("pipelines.json")],
    ];
    const fetchMock = vi.fn(async (url: string, _init: RequestInit) => {
      const hit = answers.find(([pattern]) => pattern.test(new URL(url).pathname));
      return new Response(hit?.[1] ?? "{}", { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const context = {
        credentials: Object.freeze({ serverUrl: "https://example.test/ci/", token: "wp-token-0123456789abcdef" }),
        logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        limiter: new RateLimiter(600),
        persistCredential: async () => undefined,
        files: { save: () => Promise.reject(new Error("none")), list: () => Promise.reject(new Error("none")), open: () => Promise.reject(new Error("none")) },
      };
      const session = await adapter.createSession(context as never);
      const input: Record<string, Record<string, unknown>> = {
        list_repos: {},
        list_pipelines: { repo: "acme/api" },
        get_pipeline: { repo: "acme/api", number: 41 },
        why_failed: { repo: "acme/api" },
        restart_pipeline: { repo: "acme/api", number: 41 },
      };
      const sent = new Map<string, string[]>();
      for (const tool of adapter.tools) {
        const before = fetchMock.mock.calls.length;
        await session.healthcheck();
        await tool.execute(session as never, tool.input.parse(input[tool.name]) as never, {} as never).catch(() => undefined);
        sent.set(
          tool.name,
          fetchMock.mock.calls.slice(before).map(([, init]) => init.method ?? "GET"),
        );
      }
      expect(fetchMock.mock.calls.length).toBeGreaterThan(8);
      for (const tool of adapter.tools) {
        const methods = sent.get(tool.name) ?? [];
        expect(methods.length, tool.name).toBeGreaterThan(0);
        // The health check and the repository lookup are GETs for every tool; only restart adds a POST, and exactly one.
        expect(methods.filter((method) => method !== "GET"), tool.name).toEqual(tool.readOnly ? [] : ["POST"]);
      }
      for (const [url, init] of fetchMock.mock.calls) {
        expect(init.body, url).toBeUndefined();
        expect(url.startsWith("https://example.test/ci/api/"), url).toBe(true);
        if (init.method === "POST") {
          expect(new URL(url).pathname, url).toBe("/ci/api/repos/12/pipelines/41");
          expect(new URL(url).search, url).toBe("");
        }
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
