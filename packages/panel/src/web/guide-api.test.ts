import { afterEach, describe, expect, it, vi } from "vitest";
import { finishGuide, loadGuide } from "./api.js";

type Answer = { status?: number; body?: unknown } | "throw";

function serve(answer: Answer): { requests: { path: string; init?: RequestInit }[] } {
  const requests: { path: string; init?: RequestInit }[] = [];
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
    requests.push({ path, ...(init === undefined ? {} : { init }) });
    if (answer === "throw") return Promise.reject(new Error("offline"));
    const status = answer.status ?? 200;
    return Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(answer.body ?? {}) });
  });
  return { requests };
}
afterEach(() => vi.unstubAllGlobals());

describe("asking whether the guide is waiting", () => {
  it("reads pending with the connection signal", async () => {
    serve({ body: { pending: true, connection: { supported: true, lastAt: 5, client: "claude-code" } } });
    expect(await loadGuide()).toEqual({ pending: true, connection: { supported: true, lastAt: 5, client: "claude-code" } });
  });

  it("reads not pending", async () => {
    serve({ body: { pending: false } });
    expect(await loadGuide()).toEqual({ pending: false });
  });

  it("treats a pending answer with no connection block as an older panel: supported nothing", async () => {
    serve({ body: { pending: true } });
    expect(await loadGuide()).toEqual({ pending: true, connection: { supported: false } });
  });

  it("ignores values of the wrong type", async () => {
    serve({ body: { pending: true, connection: { supported: true, lastAt: "yesterday", client: 7 } } });
    expect(await loadGuide()).toEqual({ pending: true, connection: { supported: true } });
  });

  it("is null for a signed-out session, an error and an unreachable panel, so the page shows no guide", async () => {
    serve({ status: 401 });
    expect(await loadGuide()).toBeNull();
    serve({ status: 500 });
    expect(await loadGuide()).toBeNull();
    serve("throw");
    expect(await loadGuide()).toBeNull();
  });

  it("an older panel with no such route is no guide", async () => {
    serve({ status: 404 });
    expect(await loadGuide()).toBeNull();
  });
});

describe("finishing the guide", () => {
  it("posts with the CSRF value", async () => {
    const { requests } = serve({ body: { pending: false } });
    expect(await finishGuide("csrf-value")).toBe(true);
    expect(requests[0]?.path).toBe("/api/guide/finish");
    expect(requests[0]?.init?.method).toBe("POST");
    expect((requests[0]?.init?.headers as Record<string, string>)["x-pontix-token"]).toBe("csrf-value");
  });

  it("is false when the panel refuses or cannot be reached", async () => {
    serve({ status: 500, body: { error: "guide_not_saved" } });
    expect(await finishGuide("t")).toBe(false);
    serve("throw");
    expect(await finishGuide("t")).toBe(false);
  });
});
