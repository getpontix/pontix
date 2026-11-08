import { afterEach, describe, expect, it, vi } from "vitest";
import { openTab } from "./dom.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("opening the provider's page", () => {
  it("reports a tab the browser allowed, and cuts it off from this page", () => {
    const tab = { opener: "this page" as unknown };
    const open = vi.fn(() => tab);
    vi.stubGlobal("window", { open });

    expect(openTab("https://accounts.example.com/a")).toBe(true);
    expect(open).toHaveBeenCalledWith("https://accounts.example.com/a", "_blank");
    expect(tab.opener).toBeNull();
  });

  it("reports a blocked tab, so the page can offer a link instead of doing nothing", () => {
    vi.stubGlobal("window", { open: () => null });

    expect(openTab("https://accounts.example.com/a")).toBe(false);
  });

  it("does not ask for noopener, which would make every answer look blocked", () => {
    const open = vi.fn(() => ({ opener: null }));
    vi.stubGlobal("window", { open });

    openTab("https://accounts.example.com/a");

    // The third argument is where `noopener` would go.
    expect(open.mock.calls[0]).toHaveLength(2);
  });
});
