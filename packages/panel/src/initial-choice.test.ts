import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inspectConfig } from "./config.js";
import { recordInitialChoice } from "./initial-choice.js";

let dir: string;
let configPath: string;
let layer: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-initial-choice-"));
  configPath = join(dir, "state", "panel.json");
  layer = join(dir, "modules");
  mkdirSync(layer, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const install = (...ids: string[]) =>
  writeFileSync(join(layer, "active.json"), JSON.stringify(Object.fromEntries(ids.map((id) => [id, "1.0.0"]))));

describe("recordInitialChoice", () => {
  it("records the connectors the layer holds, once, and a later install stays off", () => {
    install("renfe");
    expect(recordInitialChoice(configPath, layer)).toEqual(["renfe"]);
    expect(inspectConfig(configPath).config.enabled).toEqual(["renfe"]);

    // A connector installed afterwards is not part of the recorded choice.
    install("renfe", "lupa");
    expect(recordInitialChoice(configPath, layer)).toBeNull();
    expect(inspectConfig(configPath).config.enabled).toEqual(["renfe"]);
  });

  it("records an empty choice for an empty layer, so a later install starts off", () => {
    expect(recordInitialChoice(configPath, layer)).toEqual([]);
    expect(JSON.parse(readFileSync(configPath, "utf8"))).toMatchObject({ enabled: [] });

    install("lupa");
    expect(recordInitialChoice(configPath, layer)).toBeNull();
    expect(inspectConfig(configPath).config.enabled).toEqual([]);
  });

  it("leaves an existing choice, even an unreadable one, untouched", () => {
    mkdirSync(join(dir, "state"), { recursive: true });
    writeFileSync(configPath, "{ not json");
    install("renfe");
    expect(recordInitialChoice(configPath, layer)).toBeNull();
    expect(readFileSync(configPath, "utf8")).toBe("{ not json");
  });
});
