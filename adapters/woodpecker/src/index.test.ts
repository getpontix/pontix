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

  it("offers the four tools, every one read-only", () => {
    expect(adapter.tools.map((tool) => tool.name).sort()).toEqual(["get_pipeline", "list_pipelines", "list_repos", "why_failed"]);
    expect(adapter.tools.every((tool) => tool.readOnly)).toBe(true);
  });

  it("gives every tool a Spanish description", () => {
    for (const tool of adapter.tools) expect(tool.descriptions?.["es"], tool.name).toBeTruthy();
  });

  it("makes the operator opt in to every tool that returns commit text or build logs", () => {
    const needing = adapter.tools.filter((tool) => tool.thirdPartyData !== undefined).map((tool) => tool.name).sort();
    expect(needing).toEqual(["get_pipeline", "list_pipelines", "why_failed"]);
  });

  it("sends no write verb and names no address of its own: every request goes to the person's server", () => {
    const root = dirname(fileURLToPath(import.meta.url));
    const files = [...readdirSync(root), ...readdirSync(join(root, "tools")).map((name) => join("tools", name))].filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    expect(files.length).toBeGreaterThan(8);
    for (const file of files) {
      const source = readFileSync(join(root, file), "utf8");
      // The manifest's `browserLogin.capture` names the POST the sign-in page makes; it is a response to listen for, not a request sent.
      if (file !== "index.ts") expect(source, file).not.toMatch(/method:\s*"(POST|PUT|PATCH|DELETE)"/);
      // Links in comments and the manifest's homepage are fine; a URL a request could be built from is not.
      for (const [url] of source.matchAll(/https?:\/\/[^\s"'`)]+/g)) {
        expect(url, `${file} mentions ${url}`).toMatch(/^https:\/\/(woodpecker-ci\.org|pontix\.dev|ci\.example\.com|example\.com|github\.com\/woodpecker-ci)/);
      }
    }
  });
});
