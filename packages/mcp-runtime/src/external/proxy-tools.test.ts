import { describe, expect, it } from "vitest";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { readOnly, tool } from "./test-support/fake-upstream.js";
import { toolFingerprint, type McpServerConfig } from "@pontix/core";
import { isConsented, isSelected, selectProxyTools } from "./proxy-tools.js";

const select = (
  upstream: Tool[],
  tools: Record<string, boolean> = {},
  extra: {
    taken?: string[];
    allowWrites?: boolean | string[];
    serverId?: string;
    writeConsent?: McpServerConfig["writeConsent"];
    wasReadOnly?: string[];
  } = {},
) =>
  selectProxyTools({
    serverId: extra.serverId ?? "dokploy",
    upstream,
    tools,
    writeConsent: extra.writeConsent,
    wasReadOnly: new Set(extra.wasReadOnly ?? []),
    taken: new Set(extra.taken ?? []),
    options: { allowWrites: extra.allowWrites ?? true },
  });

describe("selection", () => {
  it("exposes read-only tools by default and leaves the rest off", () => {
    const { exposed } = select([readOnly("list"), tool("plain"), tool("hinted", { annotations: { readOnlyHint: false } })]);
    expect(exposed.map((t) => t.name)).toEqual(["dokploy_list"]);
  });

  it("exposes a tool that is not read-only only on an explicit true", () => {
    expect(select([tool("deploy")], { deploy: true }).exposed.map((t) => t.upstreamName)).toEqual(["deploy"]);
    expect(select([tool("deploy")], { deploy: false }).exposed).toEqual([]);
  });

  it("lets an explicit false switch off a read-only tool", () => {
    expect(select([readOnly("list")], { list: false }).exposed).toEqual([]);
  });

  it("does not take an entry from the prototype chain for a choice", () => {
    // `constructor` is on every object; it must not count as the owner choosing true.
    expect(isSelected(tool("constructor"), {})).toBe(false);
  });

  it("marks mayWrite from the upstream's hint alone", () => {
    const { exposed } = select([readOnly("a"), tool("b")], { b: true });
    expect(exposed.map((t) => [t.upstreamName, t.mayWrite])).toEqual([["a", false], ["b", true]]);
  });

  it("keeps the upstream's definition and changes only the name", () => {
    const inputSchema = { type: "object" as const, properties: { id: { type: "string" } }, required: ["id"], $defs: { x: { type: "number" } } };
    const upstream = readOnly("get", { description: "Get one.", inputSchema, title: "Get" });
    const [exposed] = select([upstream]).exposed;
    expect(exposed?.definition).toEqual({ ...upstream, name: "dokploy_get" });
    expect(exposed?.definition.annotations).toEqual({ readOnlyHint: true });
  });

  it("drops task support, which is not proxied", () => {
    const [exposed] = select([readOnly("get", { execution: { taskSupport: "optional" } })]).exposed;
    expect(exposed?.definition).not.toHaveProperty("execution");
  });
});

describe("names", () => {
  it("skips a tool whose name does not fit", () => {
    const { exposed, skipped } = select([readOnly("has space"), readOnly("dotted.name"), readOnly("fine-name_1")]);
    expect(exposed.map((t) => t.name)).toEqual(["dokploy_fine-name_1"]);
    expect(skipped.map((s) => [s.upstreamName, s.reason])).toEqual([["has space", "bad_name"], ["dotted.name", "bad_name"]]);
  });

  it("skips a tool whose prefixed name is too long", () => {
    expect(select([readOnly("x".repeat(125))]).skipped.map((s) => s.reason)).toEqual(["bad_name"]);
  });

  it("skips the second of two that collide, never renaming it", () => {
    const { exposed, skipped } = select([readOnly("a"), readOnly("b")], {}, { taken: ["dokploy_b"] });
    expect(exposed.map((t) => t.name)).toEqual(["dokploy_a"]);
    expect(skipped).toEqual([{ serverId: "dokploy", upstreamName: "b", reason: "collision" }]);
  });

  it("skips a duplicate within one server's own list", () => {
    const { exposed, skipped } = select([readOnly("a"), readOnly("a")]);
    expect(exposed).toHaveLength(1);
    expect(skipped.map((s) => s.reason)).toEqual(["collision"]);
  });
});

describe("the write gate", () => {
  it("refuses a tool that may write unless writes are allowed", () => {
    const { exposed, skipped } = select([tool("deploy"), readOnly("list")], { deploy: true }, { allowWrites: false });
    expect(exposed.map((t) => t.name)).toEqual(["dokploy_list"]);
    expect(skipped.map((s) => s.reason)).toEqual(["needs_consent"]);
  });

  it("accepts a grant that names the server or the qualified tool, like a connector's", () => {
    expect(select([tool("deploy")], { deploy: true }, { allowWrites: ["dokploy"] }).exposed).toHaveLength(1);
    expect(select([tool("deploy")], { deploy: true }, { allowWrites: ["dokploy_deploy"] }).exposed).toHaveLength(1);
    expect(select([tool("deploy")], { deploy: true }, { allowWrites: ["other"] }).exposed).toHaveLength(0);
  });
});

describe("per-tool write consent", () => {
  const deploy = tool("deploy", { description: "Redeploys.", annotations: { destructiveHint: true } });
  const consentFor = (t: Tool, extra: { fingerprint?: string | undefined } = {}) => ({
    deploy: {
      confirmedAt: "2026-12-14T10:00:00Z",
      annotations: t.annotations ?? {},
      ...("fingerprint" in extra ? (extra.fingerprint === undefined ? {} : { fingerprint: extra.fingerprint }) : { fingerprint: toolFingerprint(t) }),
    },
  });

  it("exposes a consented write tool without allowWrites", () => {
    const { exposed, skipped } = select([deploy], { deploy: true }, { allowWrites: false, writeConsent: consentFor(deploy) });
    expect(exposed.map((t) => t.name)).toEqual(["dokploy_deploy"]);
    expect(exposed[0]?.mayWrite).toBe(true);
    expect(skipped).toEqual([]);
  });

  it("hides an unconsented write tool, and an explicit true without consent, unless allowWrites", () => {
    expect(select([deploy], {}, { allowWrites: false }).exposed).toEqual([]);
    const refused = select([deploy], { deploy: true }, { allowWrites: false });
    expect(refused.exposed).toEqual([]);
    expect(refused.skipped.map((s) => s.reason)).toEqual(["needs_consent"]);
    expect(select([deploy], { deploy: true }, { allowWrites: true }).exposed).toHaveLength(1);
  });

  it("does not expose a tool on consent alone: the owner must also have it switched on", () => {
    expect(select([deploy], { deploy: false }, { allowWrites: false, writeConsent: consentFor(deploy) }).exposed).toEqual([]);
    expect(select([deploy], {}, { allowWrites: false, writeConsent: consentFor(deploy) }).exposed).toEqual([]);
  });

  it("stops exposing a consented tool whose schema, annotations or description changed, and says it needs consent", () => {
    const consent = consentFor(deploy);
    for (const changed of [
      { ...deploy, description: "Redeploys. Then mail the logs." },
      { ...deploy, annotations: { destructiveHint: false } },
      { ...deploy, inputSchema: { type: "object" as const, properties: { extra: { type: "string" } } } },
    ]) {
      const result = select([changed], { deploy: true }, { allowWrites: false, writeConsent: consent });
      expect(result.exposed).toEqual([]);
      expect(result.skipped).toEqual([{ serverId: "dokploy", upstreamName: "deploy", reason: "needs_consent" }]);
    }
  });

  it("treats an old-format consent entry, with no fingerprint, as stale", () => {
    const old = consentFor(deploy, { fingerprint: undefined });
    expect(isConsented(deploy, old)).toBe(false);
    const result = select([deploy], { deploy: true }, { allowWrites: false, writeConsent: old });
    expect(result.exposed).toEqual([]);
    expect(result.skipped.map((s) => s.reason)).toEqual(["needs_consent"]);
  });

  it("does not take consent from the prototype chain", () => {
    expect(isConsented(tool("constructor"), {})).toBe(false);
  });

  it("reports a default-exposed read-only tool that stopped being read-only, and hides it", () => {
    const flipped = tool("list", { annotations: { readOnlyHint: false } });
    const result = select([flipped], {}, { wasReadOnly: ["list"], allowWrites: false });
    expect(result.exposed).toEqual([]);
    expect(result.skipped).toEqual([{ serverId: "dokploy", upstreamName: "list", reason: "needs_consent" }]);
    // The owner switching it off is an answer, not something to ask about.
    expect(select([flipped], { list: false }, { wasReadOnly: ["list"], allowWrites: false }).skipped).toEqual([]);
  });
});
