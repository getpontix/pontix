import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SIGNED_OUT,
  ConfigUnreadableError,
  SignInError,
  setToolConsent,
  changePermissions,
  addAccount,
  answerLogin,
  cancelLogin,
  pollLogin,
  startInteractiveLogin,
  checkModule,
  createToken,
  installConnector,
  loadAll,
  loadCatalog,
  loadConnect,
  loadTokens,
  loginModule,
  removeAccount,
  renamePrimary,
  revokeToken,
  saveCredentials,
  ServerUrlRefused,
  signIn,
  startSignIn,
  switchModule,
  uninstallModule,
} from "./api.js";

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

  it("keeps the address of the sign-in browser when the panel names one, and null when it does not", async () => {
    for (const [body, expected] of [
      [{ modules: [], canStore: true, loginViewUrl: "http://localhost:3000/" }, "http://localhost:3000/"],
      [{ modules: [], canStore: true }, null],
    ] as const) {
      serve({
        "/api/session": { body: { signedIn: true, token: "csrf-1" } },
        "/api/catalog": { body: { connectors: [] } },
        "/api/modules": { body },
        "/api/activity": { body: { reported: false, events: [], drift: [] } },
        "/api/icons": { body: { ids: [] } },
      });

      const loaded = await loadAll();

      expect(loaded === SIGNED_OUT ? undefined : loaded.loginViewUrl).toBe(expected);
    }
  });

  it("keeps the credentialed viewer address apart from the plain one, and null when absent", async () => {
    for (const [body, expected] of [
      [{ modules: [], loginViewUrl: "http://localhost:3000/", loginViewOpenUrl: "http://pontix:pw@localhost:3000/" }, "http://pontix:pw@localhost:3000/"],
      [{ modules: [], loginViewUrl: "http://localhost:3000/" }, null],
    ] as const) {
      serve({
        "/api/session": { body: { signedIn: true, token: "csrf-1" } },
        "/api/catalog": { body: { connectors: [] } },
        "/api/modules": { body },
        "/api/activity": { body: { reported: false, events: [], drift: [] } },
        "/api/icons": { body: { ids: [] } },
      });

      const loaded = await loadAll();

      expect(loaded === SIGNED_OUT ? undefined : loaded.loginViewOpenUrl).toBe(expected);
      expect(loaded === SIGNED_OUT ? undefined : loaded.loginViewUrl).toBe("http://localhost:3000/");
    }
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
      expect(sent?.["x-pontix-token"]).toBe("tok");
    });
  });

  it("sends an empty header rather than the word undefined when there is no session", () => {
    let sent: Record<string, string> | undefined;
    vi.stubGlobal("fetch", (_path: string, init: { headers: Record<string, string> }) => {
      sent = init.headers;
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ modules: [] }) });
    });

    return switchModule("mercadona", true, null).then(() => {
      expect(sent?.["x-pontix-token"]).toBe("");
    });
  });

  it("fails loudly when the panel refuses the write", () => {
    // The caller puts the button back and says so. Resolving with nothing would
    // leave a disabled button and the appearance of a save.
    serve({ "/api/modules": { status: 403, body: { error: "csrf_check_failed" } } });

    return expect(saveCredentials("mercadona", { password: "x" }, "tok")).rejects.toThrow("403");
  });
});

describe("saving a server address the server refuses", () => {
  it("raises an error that carries why, so the page can say it in the reader's language", async () => {
    serve({ "/api/modules": { status: 400, body: { error: "invalid_server_url", reason: "not_https", message: "x" } } });
    await expect(saveCredentials("ci", { serverUrl: "http://a" }, "tok")).rejects.toMatchObject({
      name: "ServerUrlRefused",
      reason: "not_https",
    });
    await expect(saveCredentials("ci", { serverUrl: "http://a" }, "tok")).rejects.toBeInstanceOf(ServerUrlRefused);
  });

  it("keeps any other 400 as the generic failure", () => {
    serve({ "/api/modules": { status: 400, body: { error: "no_values" } } });
    return expect(saveCredentials("ci", { a: "b" }, "tok")).rejects.toThrow("400");
  });
});

describe("a change the panel refuses because its config is unreadable", () => {
  it("raises a distinct error, carrying the file name, for a switch and for a consent", async () => {
    serve({ "/api/modules": { status: 409, body: { error: "config_unreadable", file: "panel.json" } } });

    await expect(switchModule("mercadona", true, "tok")).rejects.toBeInstanceOf(ConfigUnreadableError);
    await expect(setToolConsent("mercadona", "list_recipients", true, "tok")).rejects.toMatchObject({ file: "panel.json" });
  });

  it("keeps any other 409 as the generic failure", () => {
    serve({ "/api/modules": { status: 409, body: { error: "something_else" } } });

    return expect(switchModule("mercadona", true, "tok")).rejects.toThrow("409");
  });

  it("loads the connectors that are enabled but not installed, and none when the panel sends none", async () => {
    const pending = [{ id: "telegram", state: "failed", code: "network", message: "x", attempts: 1 }];
    for (const [extra, expected] of [[{ pendingInstalls: pending }, pending], [{}, []]] as const) {
      serve({
        "/api/session": { body: { signedIn: true, token: "t" } },
        "/api/catalog": { body: { connectors: [] } },
        "/api/modules": { body: { modules: [], ...extra } },
        "/api/activity": { body: { reported: false, events: [], drift: [] } },
        "/api/icons": { body: { ids: [] } },
      });

      const loaded = await loadAll();

      expect(loaded === SIGNED_OUT ? undefined : loaded.pendingInstalls).toEqual(expected);
    }
  });

  it("loads the flag with the module list, and null when the panel does not send it", async () => {
    for (const [extra, expected] of [[{ configUnreadable: "panel.json" }, "panel.json"], [{}, null]] as const) {
      serve({
        "/api/session": { body: { signedIn: true, token: "t" } },
        "/api/catalog": { body: { connectors: [] } },
        "/api/modules": { body: { modules: [], ...extra } },
        "/api/activity": { body: { reported: false, events: [], drift: [] } },
        "/api/icons": { body: { ids: [] } },
      });

      const loaded = await loadAll();

      expect(loaded === SIGNED_OUT ? undefined : loaded.configUnreadable).toBe(expected);
    }
  });
});

describe("starting a browser sign-in", () => {
  it("posts to the module's start route with the CSRF header and returns the URL", async () => {
    const calls: { path: string; init: { method?: string; headers?: Record<string, string> } }[] = [];
    vi.stubGlobal("fetch", (path: string, init: { method?: string; headers?: Record<string, string> }) => {
      calls.push({ path, init });
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ url: "https://accounts.example.com/authorize?state=s" }),
      });
    });

    const started = await startSignIn("notebook", "tok");

    expect(started.url).toBe("https://accounts.example.com/authorize?state=s");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe("/api/modules/notebook/oauth/start");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers?.["x-pontix-token"]).toBe("tok");
  });

  it("keeps the field a missing client id names, rather than a bare status", async () => {
    serve({ "/api/modules/notebook/oauth/start": { status: 400, body: { error: "client_id_missing", field: "client_id" } } });

    const failure = await startSignIn("notebook", "tok").catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SignInError);
    expect((failure as SignInError).error).toBe("client_id_missing");
    expect((failure as SignInError).field).toBe("client_id");
    expect((failure as SignInError).status).toBe(400);
  });

  it("still fails with a code when the body is not the one it expected", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve({ ok: false, status: 502, json: () => Promise.reject(new Error("not json")) }),
    );

    const failure = await startSignIn("notebook", "tok").catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SignInError);
    expect((failure as SignInError).status).toBe(502);
  });

  it("refuses an address that is not a web page, so it never reaches a link", async () => {
    // The server only builds https addresses from a checked declaration. This is
    // the browser not trusting that on its own, because an href runs script.
    serve({ "/api/modules/notebook/oauth/start": { body: { url: "javascript:alert(1)" } } });

    await expect(startSignIn("notebook", "tok")).rejects.toBeInstanceOf(SignInError);
  });

  it("encodes the module id into the path", async () => {
    const { asked } = serve({ "/api/modules/": { body: { url: "https://accounts.example.com/a" } } });

    await startSignIn("a/b", "tok");

    expect(asked[0]).toBe("/api/modules/a%2Fb/oauth/start");
  });
});

describe("logging in through the panel host", () => {
  it("posts to the login route with the session header and returns the verdict", async () => {
    let sent: { path: string; headers?: Record<string, string> } | undefined;
    vi.stubGlobal("fetch", (path: string, init: { headers: Record<string, string> }) => {
      sent = { path, headers: init.headers };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: false, message: "nope" }) });
    });

    await expect(loginModule("wallapop", "tok")).resolves.toEqual({ ok: false, message: "nope" });
    expect(sent?.path).toBe("/api/modules/wallapop/login");
    expect(sent?.headers?.["x-pontix-token"]).toBe("tok");
  });

  it("throws when the panel refuses the request", () => {
    serve({ "/api/modules/gcal/login": { status: 404, body: { error: "use_http_oauth" } } });

    return expect(loginModule("gcal", "tok")).rejects.toMatchObject({ status: 404, error: "use_http_oauth" });
  });

  it("carries the server's code when a login is already running", async () => {
    serve({ "/api/modules/telegram/login": { status: 409, body: { error: "login_in_progress" } } });

    const failure = await loginModule("telegram", "tok").catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(SignInError);
    expect(failure).toMatchObject({ status: 409, error: "login_in_progress" });
  });

  it("falls back to the status when the refusal has no readable body", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve({ ok: false, status: 500, json: () => Promise.reject(new Error("not json")) }),
    );

    await expect(loginModule("gcal", "tok")).rejects.toMatchObject({ status: 500, error: "http_500" });
  });
});

describe("requests for an account", () => {
  /** The last request, with its body, as the page sent it. */
  function record(answer: Answer = {}): { last: () => { path: string; init: RequestInit } } {
    let seen: { path: string; init: RequestInit } | undefined;
    vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
      seen = { path, init };
      const status = answer.status ?? 200;
      return Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(answer.body ?? {}) });
    });
    return { last: () => seen as { path: string; init: RequestInit } };
  }
  const body = (init: RequestInit) => JSON.parse(String(init.body));

  it("sends the account with the credentials, and nothing extra for the primary", async () => {
    const sent = record({ body: { modules: [] } });

    await saveCredentials("mercadona", { password: "x" }, "t", "maria");
    expect(body(sent.last().init)).toEqual({ values: { password: "x" }, account: "maria" });

    await saveCredentials("mercadona", { password: "x" }, "t");
    expect(body(sent.last().init)).toEqual({ values: { password: "x" } });
  });

  it("puts the account in a JSON body for check, login and sign-in, and sends no body for the primary", async () => {
    const sent = record({ body: { ok: true, url: "https://accounts.example/authorize" } });

    await checkModule("mercadona", "t", "maria");
    expect(body(sent.last().init)).toEqual({ account: "maria" });
    expect((sent.last().init.headers as Record<string, string>)["x-pontix-token"]).toBe("t");

    await loginModule("duin", "t", "maria");
    expect(body(sent.last().init)).toEqual({ account: "maria" });

    await startSignIn("gcal", "t", "maria");
    expect(body(sent.last().init)).toEqual({ account: "maria" });

    await checkModule("mercadona", "t");
    expect(sent.last().init.body).toBeUndefined();
  });

  it("asks to add, remove and rename, and says why a change was refused", async () => {
    const sent = record();
    await addAccount("mercadona", "maria", "t");
    expect(sent.last().path).toBe("/api/modules/mercadona/accounts");
    expect(body(sent.last().init)).toEqual({ name: "maria" });

    await removeAccount("mercadona", "maria", "t");
    expect(sent.last().path).toBe("/api/modules/mercadona/accounts/remove");
    expect(body(sent.last().init)).toEqual({ account: "maria" });

    await renamePrimary("mercadona", "personal", "t");
    expect(sent.last().path).toBe("/api/modules/mercadona/accounts/primary");

    record({ status: 409, body: { error: "account_exists", message: "taken" } });
    expect(await addAccount("mercadona", "maria", "t")).toEqual({ ok: false, error: "account_exists", message: "taken" });
  });
});

describe("an interactive login", () => {
  /** Every request made, with its method, headers and body. */
  function record(status = 200, body: unknown = {}): { calls: { path: string; init: RequestInit | undefined }[] } {
    const calls: { path: string; init: RequestInit | undefined }[] = [];
    vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
      calls.push({ path, init });
      return Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) });
    });
    return { calls };
  }

  it("starts for an account and returns the session", async () => {
    const { calls } = record(200, { session: "abc" });

    await expect(startInteractiveLogin("telegram", "tok", "work")).resolves.toEqual({ session: "abc" });
    expect(calls[0]?.path).toBe("/api/modules/telegram/interactive-login");
    expect((calls[0]?.init?.headers as Record<string, string>)["x-pontix-token"]).toBe("tok");
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ account: "work" }));
  });

  it("sends the page's language with the start", async () => {
    const { calls } = record(200, { session: "abc" });

    await startInteractiveLogin("telegram", "tok", undefined, "es");
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ locale: "es" }));
    await startInteractiveLogin("telegram", "tok", "work", "en");
    expect(calls[1]?.init?.body).toBe(JSON.stringify({ account: "work", locale: "en" }));
  });

  it("says why it was refused", async () => {
    record(409, { error: "login_in_progress" });

    await expect(startInteractiveLogin("telegram", "tok")).rejects.toMatchObject({ status: 409, error: "login_in_progress" });
  });

  it("hands back the running login's id on a 409, so the page can resume it", async () => {
    record(409, { error: "login_in_progress", session: "running" });

    await expect(startInteractiveLogin("telegram", "tok")).rejects.toMatchObject({ status: 409, session: "running" });
  });

  it("polls after a cursor, and reads a gone session as null", async () => {
    const { calls } = record(200, { events: [{ seq: 3, type: "say", text: "hi" }], done: false });
    await expect(pollLogin("sid", 2)).resolves.toEqual({ events: [{ seq: 3, type: "say", text: "hi" }], done: false });
    expect(calls[0]?.path).toBe("/api/login-sessions/sid/events?after=2");

    record(404);
    await expect(pollLogin("sid", 0)).resolves.toBeNull();
  });

  it("sends an answer with the header and says whether it was taken", async () => {
    const { calls } = record(200);
    await expect(answerLogin("sid", "2", "s3cret", "tok")).resolves.toBe(true);
    expect(calls[0]?.path).toBe("/api/login-sessions/sid/answer");
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ id: "2", value: "s3cret" }));
    expect((calls[0]?.init?.headers as Record<string, string>)["x-pontix-token"]).toBe("tok");

    record(409);
    await expect(answerLogin("sid", "2", true, "tok")).resolves.toBe(false);
  });

  it("cancels with the header, and says whether the panel confirmed", async () => {
    const { calls } = record(200);
    await expect(cancelLogin("sid", "tok")).resolves.toBe(true);
    record(404);
    await expect(cancelLogin("sid", "tok")).resolves.toBe(false);
    record(200);
    await cancelLogin("sid", "tok");
    expect(calls[0]?.path).toBe("/api/login-sessions/sid/cancel");
    expect(calls[0]?.init?.method).toBe("POST");
  });
});

describe("loadConnect", () => {
  it("returns what the panel answered", async () => {
    const { asked } = serve({ "/api/connect": { body: { available: true, url: "http://x/mcp", token: "abc" } } });

    expect(await loadConnect()).toEqual({ available: true, url: "http://x/mcp", token: "abc" });
    expect(asked).toEqual(["/api/connect"]);
  });

  it("is null without a session and on a failure, never an exception", async () => {
    serve({ "/api/connect": { status: 401 } });
    expect(await loadConnect()).toBeNull();
    serve({ "/api/connect": { status: 500 } });
    expect(await loadConnect()).toBeNull();
  });

  it("is not asked for by loadAll, so the token is not fetched until the pane opens", async () => {
    const { asked } = serve({
      "/api/session": { body: { signedIn: true } },
      "/api/catalog": { body: { connectors: [] } },
      "/api/modules": { body: { modules: [] } },
      "/api/activity": { body: { reported: false, events: [], drift: [] } },
      "/api/icons": { body: { ids: [] } },
    });
    await loadAll();
    expect(asked).not.toContain("/api/connect");
  });
});

describe("loadAll and the catalogue's registry state", () => {
  it("carries whether the registry was offline and whether the panel is in a container", async () => {
    serve({
      "/api/session": { body: { signedIn: true } },
      "/api/catalog": { body: { connectors: [], registry: "offline", container: true } },
      "/api/modules": { body: { modules: [] } },
      "/api/activity": { body: { reported: false, events: [], drift: [] } },
      "/api/icons": { body: { ids: [] } },
    });

    const loaded = await loadAll();

    expect(loaded).toMatchObject({ registry: "offline", container: true });
  });

  it("treats an older answer as live and unknown-container", async () => {
    serve({
      "/api/session": { body: { signedIn: true } },
      "/api/catalog": { body: { connectors: [] } },
      "/api/modules": { body: { modules: [] } },
      "/api/activity": { body: { reported: false, events: [], drift: [] } },
      "/api/icons": { body: { ids: [] } },
    });

    expect(await loadAll()).toMatchObject({ registry: "live", container: null });
  });
});

describe("installConnector", () => {
  function reply(status: number, body: unknown): { calls: { path: string; init: { method?: string; headers?: Record<string, string> } }[] } {
    const calls: { path: string; init: { method?: string; headers?: Record<string, string> } }[] = [];
    vi.stubGlobal("fetch", (path: string, init: { method?: string; headers?: Record<string, string> }) => {
      calls.push({ path, init });
      return Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
    });
    return { calls };
  }

  it("posts the id, URL-encoded, with the CSRF header and nothing else", async () => {
    const { calls } = reply(200, { ok: true, id: "a b", version: "1.0.0", restartRequired: true });

    await installConnector("a b", "tok");

    expect(calls[0]?.path).toBe("/api/catalog/a%20b/install");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers?.["x-pontix-token"]).toBe("tok");
  });

  it("returns the version, and the modules only when the server sent them", async () => {
    reply(200, { ok: true, version: "1.0.0", modules: [{ id: "x" }], restartRequired: true });
    await expect(installConnector("x", "tok")).resolves.toEqual({ ok: true, version: "1.0.0", live: false, modules: [{ id: "x" }] });

    reply(200, { ok: true, version: "1.0.0", modulesStale: true, restartRequired: true });
    await expect(installConnector("x", "tok")).resolves.toEqual({ ok: true, version: "1.0.0", live: false });
  });

  it("says when the server applied it live, as the container's module layer does", async () => {
    reply(200, { ok: true, version: "1.0.0", live: true, modules: [{ id: "x" }] });
    await expect(installConnector("x", "tok")).resolves.toEqual({ ok: true, version: "1.0.0", live: true, modules: [{ id: "x" }] });

    reply(200, { ok: true, version: "1.0.0", live: "yes" });
    await expect(installConnector("x", "tok")).resolves.toMatchObject({ live: false });
  });

  it("maps a layer refusal to its code and message", async () => {
    reply(422, { ok: false, error: "dependency_changed", message: "it needs a new image" });

    await expect(installConnector("x", "tok")).resolves.toEqual({
      ok: false,
      error: "dependency_changed",
      message: "it needs a new image",
    });
  });

  it("maps a failed install to its message and output tail", async () => {
    reply(502, { error: "install_failed", message: "pnpm failed", output: "ERR_PNPM" });

    await expect(installConnector("x", "tok")).resolves.toEqual({
      ok: false,
      error: "install_failed",
      message: "pnpm failed",
      output: "ERR_PNPM",
    });
  });

  it("maps refusals by their code, and survives a body that is not JSON", async () => {
    reply(409, { error: "install_in_progress" });
    await expect(installConnector("x", "tok")).resolves.toEqual({ ok: false, error: "install_in_progress" });

    vi.stubGlobal("fetch", () =>
      Promise.resolve({ ok: false, status: 403, json: () => Promise.reject(new Error("not json")) }),
    );
    await expect(installConnector("x", null)).resolves.toEqual({ ok: false, error: "http_403" });
  });
});

describe("loadCatalog", () => {
  it("returns the connectors the server describes now, install descriptors included", async () => {
    const connectors = [{ id: "x", installed: false, install: { kind: "layer", package: "@pontix/adapter-x", version: "1.0.0" } }];
    vi.stubGlobal("fetch", () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ connectors }) }));
    await expect(loadCatalog()).resolves.toEqual(connectors);
  });

  it("is null when there is no session or the answer cannot be read", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) }));
    await expect(loadCatalog()).resolves.toBeNull();
    vi.stubGlobal("fetch", () => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) }));
    await expect(loadCatalog()).resolves.toBeNull();
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
    await expect(loadCatalog()).resolves.toBeNull();
  });
});

describe("uninstallModule", () => {
  function reply(status: number, body: unknown): { calls: { path: string; init: { method?: string; headers?: Record<string, string> } }[] } {
    const calls: { path: string; init: { method?: string; headers?: Record<string, string> } }[] = [];
    vi.stubGlobal("fetch", (path: string, init: { method?: string; headers?: Record<string, string> }) => {
      calls.push({ path, init });
      return Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
    });
    return { calls };
  }

  it("posts only the id, URL-encoded, with the CSRF header", async () => {
    const { calls } = reply(200, { ok: true, id: "a b", live: true });

    await uninstallModule("a b", "tok");

    expect(calls[0]?.path).toBe("/api/modules/a%20b/uninstall");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers?.["x-pontix-token"]).toBe("tok");
  });

  it("returns the modules only when the server sent them", async () => {
    reply(200, { ok: true, modules: [{ id: "x" }] });
    await expect(uninstallModule("x", "tok")).resolves.toEqual({ ok: true, modules: [{ id: "x" }] });

    reply(200, { ok: true, modulesStale: true });
    await expect(uninstallModule("x", "tok")).resolves.toEqual({ ok: true });
  });

  it("maps a refusal to its code and message, and survives a body that is not JSON", async () => {
    reply(409, { error: "not_layer_only", message: "part of this checkout" });
    await expect(uninstallModule("x", "tok")).resolves.toEqual({ ok: false, error: "not_layer_only", message: "part of this checkout" });

    vi.stubGlobal("fetch", () =>
      Promise.resolve({ ok: false, status: 500, json: () => Promise.reject(new Error("not json")) }),
    );
    await expect(uninstallModule("x", null)).resolves.toEqual({ ok: false, message: "HTTP 500" });
  });
});

describe("changing a connector's permissions", () => {
  it("posts one operation to the connector's permissions route with the CSRF header", async () => {
    const calls: { path: string; body: unknown; headers: Record<string, string> }[] = [];
    vi.stubGlobal("fetch", async (path: string, init: { body: string; headers: Record<string, string> }) => {
      calls.push({ path, body: JSON.parse(init.body), headers: init.headers });
      return new Response(JSON.stringify({ modules: [] }), { status: 200 });
    });

    await changePermissions("wall apop", { op: "addGrant", tool: "add", account: "@primary", confirmed: true }, "tok");

    expect(calls).toEqual([
      {
        path: "/api/modules/wall%20apop/permissions",
        body: { op: "addGrant", tool: "add", account: "@primary", confirmed: true },
        headers: { "content-type": "application/json", "x-pontix-token": "tok" },
      },
    ]);
  });

  it("raises the unreadable-config error, and keeps any other refusal generic", async () => {
    serve({ "/api/modules": { status: 409, body: { error: "config_unreadable", file: "panel.json" } } });
    await expect(changePermissions("a", { op: "addDeny" }, "tok")).rejects.toBeInstanceOf(ConfigUnreadableError);

    serve({ "/api/modules": { status: 409, body: { error: "permissions_unreadable" } } });
    await expect(changePermissions("a", { op: "addDeny" }, "tok")).rejects.toThrow("409");
  });
});

describe("API tokens", () => {
  it("reads the list, and says nothing is there for a signed-out session or a failure", async () => {
    serve({ "/api/tokens": { body: { state: "ok", tokens: [] } } });
    await expect(loadTokens()).resolves.toMatchObject({ state: "ok" });
    serve({ "/api/tokens": { status: 401 } });
    await expect(loadTokens()).resolves.toBeNull();
    serve({ "/api/tokens": { status: 500 } });
    await expect(loadTokens()).resolves.toBeNull();
  });

  it("creates with the CSRF header and a JSON body, and hands the secret on", async () => {
    const calls: { path: string; method: string | undefined; body: unknown; headers: unknown }[] = [];
    vi.stubGlobal("fetch", (path: string, init: { method?: string; body: string; headers: unknown }) => {
      calls.push({ path, method: init.method, body: JSON.parse(init.body), headers: init.headers });
      return Promise.resolve({ ok: true, status: 201, json: () => Promise.resolve({ secret: "pontix_s", token: { id: "a", name: "n" } }) });
    });

    const outcome = await createToken({ name: "n", scope: { modules: "*", writes: false }, expiresInDays: null }, "tok");

    expect(outcome).toEqual({ ok: true, secret: "pontix_s", token: { id: "a", name: "n" } });
    expect(calls).toEqual([
      {
        path: "/api/tokens",
        method: "POST",
        body: { name: "n", scope: { modules: "*", writes: false }, expiresInDays: null },
        headers: { "content-type": "application/json", "x-pontix-token": "tok" },
      },
    ]);
  });

  it("gives the code a refusal carries, and a plain one for a network failure", async () => {
    serve({ "/api/tokens": { status: 503, body: { error: "tokens_busy", message: "x" } } });
    await expect(createToken({}, "tok")).resolves.toEqual({ ok: false, error: "tokens_busy" });
    serve({ "/api/tokens": { status: 500 } });
    await expect(createToken({}, "tok")).resolves.toEqual({ ok: false, error: "unreachable" });
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    await expect(createToken({}, "tok")).resolves.toEqual({ ok: false, error: "unreachable" });
  });

  it("does not take an answer without a secret for a created token", async () => {
    serve({ "/api/tokens": { status: 200, body: { token: { id: "a" } } } });
    await expect(createToken({}, "tok")).resolves.toMatchObject({ ok: false });
  });

  it("revokes with DELETE and the header, escaping the id", async () => {
    const calls: { path: string; method: string | undefined; headers: unknown }[] = [];
    vi.stubGlobal("fetch", (path: string, init: { method?: string; headers: unknown }) => {
      calls.push({ path, method: init.method, headers: init.headers });
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ revoked: "a/b" }) });
    });
    await expect(revokeToken("a/b", "tok")).resolves.toEqual({ ok: true });
    expect(calls).toEqual([{ path: "/api/tokens/a%2Fb", method: "DELETE", headers: { "x-pontix-token": "tok" } }]);

    serve({ "/api/tokens": { status: 404, body: { error: "no_such_token" } } });
    await expect(revokeToken("x", "tok")).resolves.toEqual({ ok: false, error: "no_such_token" });
  });
});
