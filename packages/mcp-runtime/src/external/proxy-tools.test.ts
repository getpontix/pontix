import { describe, expect, it } from "vitest";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { readOnly, tool } from "./test-support/fake-upstream.js";
import { isSelected, selectProxyTools } from "./proxy-tools.js";

const select = (
  upstream: Tool[],
  tools: Record<string, boolean> = {},
  extra: { taken?: string[]; allowWrites?: boolean | string[]; serverId?: string } = {},
) =>
  selectProxyTools({
    serverId: extra.serverId ?? "dokploy",
    upstream,
    tools,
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
    expect(skipped.map((s) => s.reason)).toEqual(["writes_not_allowed"]);
  });

  it("accepts a grant that names the server or the qualified tool, like a connector's", () => {
    expect(select([tool("deploy")], { deploy: true }, { allowWrites: ["dokploy"] }).exposed).toHaveLength(1);
    expect(select([tool("deploy")], { deploy: true }, { allowWrites: ["dokploy_deploy"] }).exposed).toHaveLength(1);
    expect(select([tool("deploy")], { deploy: true }, { allowWrites: ["other"] }).exposed).toHaveLength(0);
  });
});
