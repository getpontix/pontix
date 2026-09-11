import { afterEach, describe, expect, it, vi } from "vitest";
import { SIGNED_OUT, loadAll, saveCredentials, signIn, switchModule } from "./api.js";

/**
 * The page's requests, against a stub.
 *
 * These are worth a test for one reason: every one of them carries a decision —
 * which ids to ask about, what a 401 means, whether the CSRF header travels —
 * and none of those was reachable while the code lived in a string.
 */
type Answer = { status?: number; body?: unknown };

function serve(routes: Readonly<Record<string, Answer>>): { asked: string[] } {
  const asked: string[] = [];
  vi.stubGlobal("fetch", (path: string, init?: { headers?: Record<string, string> }) => {
    asked.push(path);
    const match = Object.keys(routes).find((route) => path.startsWith(route));
    const answer = match === undefined ? { status: 404 } : (routes[match] as Answer);
    const status = answer.status ?? 200;
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      json: () => Promise.resolve(answer.body ?? {}),
      // Echoed back so a test can assert what travelled with the request.
      sent: init?.headers,
    });
  });
  return { asked };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loading everything the panel knows", () => {
  it("reports no session rather than an error, because that is a normal first visit", () => {
    serve({
      "/api/session": { status: 401 },
      "/api/catalog": { status: 401 },
      "/api/modules": { status: 401 },
      "/api/activity": { status: 401 },
    });

    return expect(loadAll()).resolves.toBe(SIGNED_OUT);
  });

  it("asks about installed connectors as well as catalogued ones", async () => {
    // Artwork is supplied by the operator as files. A connector installed but
    // absent from the registry still has some if somebody put a file there, and
    // asking only about the registry is how it renders as a generated tile.
    const { asked } = serve({
      "/api/session": { body: { signedIn: true, token: "csrf-1" } },
      "/api/catalog": { body: { connectors: [{ id: "lupa", name: "Lupa", category: "supermarket", status: "planned" }] } },
      "/api/modules": { body: { modules: [{ id: "mercadona" }], canStore: true } },
      "/api/activity": { body: { reported: false, events: [], drift: [] } },
      "/api/icons": { body: { ids: ["mercadona"] } },
    });

    const loaded = await loadAll();

    expect(loaded).not.toBe(SIGNED_OUT);
    const icons = asked.find((path) => path.startsWith("/api/icons"));
    expect(icons).toBe(`/api/icons?ids=${encodeURIComponent("mercadona,lupa")}`);
    // The CSRF value travels with the load, so a session restored from a
    // cookie can write without signing in again.
    expect(loaded === SIGNED_OUT ? null : loaded.token).toBe("csrf-1");
  });

  it("carries on without activity rather than failing the whole load", async () => {
    // A panel that has never had a server run is the common case, and it must
    // still show what is installed.
    serve({
      "/api/session": { body: { signedIn: true, token: "csrf-1" } },
      "/api/catalog": { body: { connectors: [] } },
      "/api/modules": { body: { modules: [], canStore: false } },
      "/api/activity": { status: 401 },
      "/api/icons": { body: { ids: [] } },
    });

    const loaded = await loadAll();

    expect(loaded).not.toBe(SIGNED_OUT);
    expect(loaded === SIGNED_OUT ? null : loaded.activity.reported).toBe(false);
  });
});

describe("signing in", () => {
  it("answers with the session value the panel handed back", () => {
    serve({ "/api/login": { body: { token: "abc" } } });

    return expect(signIn("open sesame")).resolves.toBe("abc");
  });

  it("answers null on a refusal instead of throwing", () => {
    // A wrong passphrase is an expected answer, and the gate has a place to
    // report it. Throwing would send it to the generic failure toast instead.
    serve({ "/api/login": { status: 401, body: { error: "no" } } });

    return expect(signIn("wrong")).resolves.toBeNull();
  });
});

describe("changing something", () => {
  it("sends the session value in a header, which is what stops a cross-site post", () => {
    let sent: Record<string, string> | undefined;
    vi.stubGlobal("fetch", (_path: string, init: { headers: Record<string, string> }) => {
      sent = init.headers;
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ modules: [] }) });
    });

    return switchModule("mercadona", true, "tok").then(() => {
      expect(sent?.["x-conduit-token"]).toBe("tok");
    });
  });

  it("sends an empty header rather than the word undefined when there is no session", () => {
    let sent: Record<string, string> | undefined;
    vi.stubGlobal("fetch", (_path: string, init: { headers: Record<string, string> }) => {
      sent = init.headers;
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ modules: [] }) });
    });

    return switchModule("mercadona", true, null).then(() => {
      expect(sent?.["x-conduit-token"]).toBe("");
    });
  });

  it("fails loudly when the panel refuses the write", () => {
    // The caller puts the button back and says so. Resolving with nothing would
    // leave a disabled button and the appearance of a save.
    serve({ "/api/modules": { status: 403, body: { error: "csrf_check_failed" } } });

    return expect(saveCredentials("mercadona", { password: "x" }, "tok")).rejects.toThrow("403");
  });
});
