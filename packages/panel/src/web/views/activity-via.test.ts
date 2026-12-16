import { describe, expect, it } from "vitest";
import { STRINGS } from "../i18n.js";
import { emptyState } from "../state.js";
import { activityView, viaBadge } from "./activity.js";

describe("a call in the Activity table", () => {
  const t = STRINGS.en;
  const call = { at: 1, module: "fuel", tool: "fuel_x", outcome: "ok" as const, durationMs: 1 };
  it("has no badge for MCP and names the token for REST", () => {
    expect(viaBadge(call, t, undefined)).toBe("");
    expect(viaBadge({ ...call, via: "rest", tokenId: "t1" }, t, { t1: "home <b>" })).toBe(
      '<span class="origin api" data-via="rest">API: home &lt;b&gt;</span>',
    );
  });
  it("falls back to the id when the token is gone, and to plain API when there is none", () => {
    expect(viaBadge({ ...call, via: "rest", tokenId: "gone1" }, t, {})).toContain("API: gone1");
    expect(viaBadge({ ...call, via: "rest" }, t, undefined)).toContain(">API<");
    expect(viaBadge({ ...call, via: "rest" }, STRINGS.es, undefined)).toContain(">API<");
  });
});

describe("the Activity pane with calls through the API", () => {
  const events = [
    { at: Date.now(), module: "fuel", tool: "fuel_search_stations", outcome: "ok" as const, durationMs: 4, via: "rest" as const, tokenId: "t1" },
    { at: Date.now(), module: "fuel", tool: "fuel_search_stations", outcome: "ok" as const, durationMs: 5 },
    { at: Date.now(), module: "fuel", tool: "fuel_search_stations", outcome: "error" as const, durationMs: 5, via: "rest" as const, tokenId: "gone1" },
  ];

  it("tells an API call from an MCP one, by the token's name or its id, and leaves MCP as it was", () => {
    const state = emptyState("en");
    state.activity = { reported: true, running: true, events, drift: [], tokenNames: { t1: "home automation" } };
    const html = activityView(state);
    expect(html).toContain(">API: home automation<");
    expect(html).toContain(">API: gone1<");
    expect(html.match(/data-via="rest"/g)).toHaveLength(2);
  });

  it("works in Spanish and without any names", () => {
    const state = emptyState("es");
    state.activity = { reported: true, running: true, events, drift: [] };
    expect(activityView(state)).toContain(">API: t1<");
  });
});
