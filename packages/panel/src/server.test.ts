import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretStore } from "@conduit/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPanel } from "./server.js";

/**
 * The panel is the one component meant to face a network, so what is pinned
 * here is the front door: nothing readable without a session, nothing writable
 * without the header a cross-site post cannot add, and no credential value in
 * any response.
 */

const PASSPHRASE = "a-long-enough-passphrase";
let dir: string;
let base: string;
let close: () => Promise<void>;

/** Stands in for the CLI, so the panel never loads adapter code in a test either. */
function fakeCli(dir: string): string {
  const path = join(dir, "fake-conduit");
  writeFileSync(
    path,
    `#!/bin/sh
if [ "$1" = "check" ]; then
  # A refused login, printed and exited non-zero — the shape the real command
  # uses, so the panel is tested against it rather than against a happy path.
  echo '{"module":"'"$2"'","ok":false,"code":"auth_failed","problem":"[auth_failed] upstream rejected the credentials"}'
  exit 1
fi
cat <<'JSON'\n${JSON.stringify({
      modules: [
        {
          id: "mercadona",
          displayName: "Mercadona",
          homepage: "https://tienda.mercadona.es",
          sourceKind: "private_api",
          category: "supermarket",
          // No verifiedAt: this one's field names are still guesses.
          credentials: [
            {
              name: "email",
              env: "CONDUIT_MERCADONA_EMAIL",
              required: true,
              secret: false,
              description: "",
            },
            {
              name: "password",
              env: "CONDUIT_MERCADONA_PASSWORD",
              required: true,
              secret: true,
              description: "",
            },
          ],
          tools: [
            {
              name: "mercadona_get_customer",
              readOnly: true,
              description:
                "Get the signed-in account holder: name and email. Written for a model, which is why it is a whole paragraph rather than a label.",
              descriptions: { es: "Obtiene el titular de la cuenta: nombre y correo. En español." },
            },
            {
              name: "mercadona_list_recipients",
              readOnly: true,
              description: "List who past orders were delivered to. Returns other people's names.",
              thirdPartyData: ["names", "addresses"],
            },
          ],
        },
        {
          id: "playtomic",
          displayName: "Playtomic",
          homepage: "https://playtomic.io",
          sourceKind: "private_api",
          category: "sport",
          verifiedAt: "2026-09-08",
          credentials: [{
              name: "email",
              env: "CONDUIT_PLAYTOMIC_EMAIL",
              required: true,
              secret: false,
              description: "",
            }],
          tools: [{ name: "playtomic_find_matches", readOnly: true, description: "" }],
        },
        {
          id: "gcal",
          displayName: "Google Calendar",
          homepage: "https://calendar.google.com",
          sourceKind: "official_api",
          category: "calendar",
          // All three fields, because `oauth` below names all three. A fixture
          // whose declaration points at credentials it does not declare models
          // a manifest the real adapter forbids, and the flow tests that come
          // next resolve exactly those names.
          credentials: [
            {
              name: "clientId",
              env: "CONDUIT_GCAL_CLIENT_ID",
              required: true,
              secret: false,
              description: "",
            },
            {
              name: "clientSecret",
              env: "CONDUIT_GCAL_CLIENT_SECRET",
              required: true,
              secret: true,
              description: "",
            },
            {
              name: "refreshToken",
              env: "CONDUIT_GCAL_REFRESH_TOKEN",
              required: true,
              secret: true,
              description: "",
            },
          ],
          oauth: {
            authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
            tokenUrl: "https://oauth2.googleapis.com/token",
            scopes: ["https://www.googleapis.com/auth/calendar.events"],
            clientIdField: "clientId",
            clientSecretField: "clientSecret",
            refreshTokenField: "refreshToken",
            extraAuthorizationParams: { prompt: "consent" },
          },
          tools: [],
        },
      ],
    })}\nJSON\n`,
    { mode: 0o755 },
  );
  chmodSync(path, 0o755);
  return path;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "conduit-panel-"));
  writeFileSync(join(dir, "conduit.env"), "CONDUIT_MERCADONA_EMAIL=me@example.test\n");
  mkdirSync(join(dir, "icons"), { recursive: true });
  // A real PNG header, so the type served is the type asked for.
  writeFileSync(join(dir, "icons", "mercadona.png"), Buffer.from("89504e470d0a1a0a", "hex"));

  const { server, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: join(dir, "panel.json"),
    sources: { cli: fakeCli(dir), envFile: join(dir, "conduit.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
    port: 0,
  });
  const address = await listen();
  base = `http://127.0.0.1:${address.port}`;
  close = () => new Promise((done) => server.close(() => done()));
});

afterEach(async () => {
  await close();
  rmSync(dir, { recursive: true, force: true });
});

async function signIn(): Promise<{ cookie: string; token: string }> {
  const response = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASSPHRASE }),
  });
  const body = (await response.json()) as { token: string };
  const cookie = (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, token: body.token };
}

describe("panel front door", () => {
  it("serves the page without a session, because the page is the sign-in form", async () => {
    const response = await fetch(base);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("allows the page to call its own API, which the sign-in form depends on", async () => {
    // `default-src 'none'` alone blocks every fetch the page makes, and the
    // browser says nothing: the button just does not work. Node's fetch ignores
    // CSP, so only this assertion catches it.
    const response = await fetch(base);

    const policy = response.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("connect-src 'self'");
  });

  it("serves JavaScript that actually parses", async () => {
    // This test used to exist because the page's script lived inside a template
    // literal, where it was a *string* to tsc: a stray brace typechecked clean,
    // shipped, and then no script ran at all — a dead sign-in button that read
    // as an auth problem. That happened twice. The script is compiled code now
    // and tsc will not emit one that does not parse, so what is left worth
    // checking is that the bytes reaching the browser are those bytes.
    const served = await (await fetch(`${base}/app/main.js`)).text();
    const parsed = spawnSync(process.execPath, ["--input-type=module", "--check"], {
      input: served,
      encoding: "utf8",
    });

    expect(parsed.stderr, parsed.stderr).toBe("");
    expect(parsed.status).toBe(0);
  });

  it("forbids the browser from ever reusing a response", async () => {
    // This one cost real time: a page cached from before `connect-src 'self'`
    // existed left the sign-in button silently doing nothing, against a server
    // that had already been fixed. The page is generated by the running build,
    // so a cached copy is always a copy of an older program.
    for (const path of ["/", "/api/session"]) {
      const response = await fetch(`${base}${path}`);

      expect(response.headers.get("cache-control"), path).toContain("no-store");
    }
  });

  it("answers HEAD without a body, so a health check does not hang", async () => {
    const response = await fetch(base, { method: "HEAD" });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
  });

  it("loads nothing from outside itself", async () => {
    const page = await (await fetch(base)).text();

    // A local tool must render correctly with no network at all. What is
    // forbidden is a *resource load* — those happen without asking. A link the
    // reader may click is not one, which matters because AGPL section 13 wants
    // a source link in the interface.
    expect(page).not.toMatch(/\ssrc=["']?(https?:)?\/\//);
    expect(page).not.toMatch(/<link\b[^>]*href=["']?(https?:)?\/\//);
    expect(page).not.toContain("@import");
    expect(page).not.toContain("//fonts.");
  });

  it("refuses to list modules without a session", async () => {
    const response = await fetch(`${base}/api/modules`);

    expect(response.status).toBe(401);
  });

  it("refuses the wrong passphrase", async () => {
    const response = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase: "not-the-passphrase" }),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("sets a session cookie the browser will not hand to another origin", async () => {
    const response = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase: PASSPHRASE }),
    });

    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
  });
});

describe("the page's own code, served as files", () => {
  it("serves the module the page asks for, as JavaScript", async () => {
    const response = await fetch(`${base}/app/main.js`);

    expect(response.status).toBe(200);
    // The type is what decides whether a browser runs it at all.
    expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await response.text()).toContain("import");
  });

  it("serves a module in the views directory, which main.js imports", async () => {
    // main.js is only an entry point. Serving it and nothing else is a page
    // that fails on its first import, which is silent unless somebody has the
    // console open.
    expect((await fetch(`${base}/app/views/modules.js`)).status).toBe(200);
  });

  it("refuses to serve the server's own code", async () => {
    // One level up from the browser modules is the code that reads the
    // credential store.
    // Only paths a client can actually send: `fetch` collapses `..` before the
    // request leaves, so an unencoded climb never arrives as one. The encoded
    // form does arrive, and `resolveAsset` is unit-tested against the rest.
    for (const path of ["/app/server.js", "/app/%2e%2e/server.js", "/app/../../package.json"]) {
      expect((await fetch(`${base}${path}`)).status, path).not.toBe(200);
    }
    expect((await fetch(`${base}/app/server.js`)).status).toBe(404);
  });

  it("carries no inline script at all, which is what lets the policy forbid them", async () => {
    const html = await (await fetch(base)).text();

    expect(html).toContain('<script type="module" src="/app/main.js">');
    expect(html.match(/<script/g) ?? []).toHaveLength(1);
    // The page's own artwork is its nav icons, and those moved into the bundle
    // with the code that renders them.
    expect(html).not.toContain("<svg");
  });

  it("forbids an inline script rather than allowing one it no longer has", async () => {
    const policy = (await fetch(base)).headers.get("content-security-policy") ?? "";

    // `'unsafe-inline'` on script-src is the directive that makes the rest of a
    // policy decorative. The page carries no inline script, so it is gone.
    expect(policy).toContain("script-src 'self'");
    expect(policy).not.toContain("script-src 'unsafe-inline'");
  });
});

describe("panel board", () => {
  it("reports which variables are set, and never their values", async () => {
    const { cookie } = await signIn();

    const response = await fetch(`${base}/api/modules`, { headers: { cookie } });
    const body = await response.text();
    const { modules } = JSON.parse(body) as {
      modules: Array<{ id: string; configured: boolean; credentials: Array<{ env: string; set: boolean }> }>;
    };

    const mercadona = modules.find((module) => module.id === "mercadona");
    expect(mercadona?.credentials.find((f) => f.env === "CONDUIT_MERCADONA_EMAIL")?.set).toBe(true);
    expect(mercadona?.credentials.find((f) => f.env === "CONDUIT_MERCADONA_PASSWORD")?.set).toBe(false);
    // The email is present in the file; its value must not be in the response.
    expect(body).not.toContain("me@example.test");
    // One required variable is missing, so the module is not configured.
    expect(mercadona?.configured).toBe(false);
  });

  it("switches a module on and reports it back as enabled", async () => {
    const { cookie, token } = await signIn();

    const response = await fetch(`${base}/api/modules/mercadona/enabled`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-conduit-token": token },
      body: JSON.stringify({ enabled: true }),
    });
    const { modules } = (await response.json()) as { modules: Array<{ id: string; enabled: boolean }> };

    expect(response.status).toBe(200);
    expect(modules.find((module) => module.id === "mercadona")?.enabled).toBe(true);
  });

  it("refuses a switch that carries the cookie but not the header", async () => {
    // Exactly the shape of a cross-site form post: the browser sends the
    // cookie by itself, and cannot add this header for another origin.
    const { cookie } = await signIn();

    const response = await fetch(`${base}/api/modules/mercadona/enabled`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });

    expect(response.status).toBe(403);
  });

  it("refuses a module id that is not a plain identifier", async () => {
    const { cookie, token } = await signIn();

    const response = await fetch(`${base}/api/modules/..%2F..%2Fetc/enabled`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-conduit-token": token },
      body: JSON.stringify({ enabled: true }),
    });

    expect(response.status).toBe(404);
  });
});

describe("panel front door, forgiving where it costs nothing", () => {
  it("accepts a passphrase pasted with surrounding whitespace", async () => {
    // A pasted secret carries a trailing space often enough that rejecting it
    // is a defect: the character is invisible, so a correct passphrase reads as
    // a wrong one and people conclude the login is broken.
    for (const pasted of [` ${PASSPHRASE}`, `${PASSPHRASE} `, `  ${PASSPHRASE}\n`]) {
      const response = await fetch(`${base}/api/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ passphrase: pasted }),
      });

      expect(response.status, `pasted as ${JSON.stringify(pasted)}`).toBe(200);
    }
  });

  it("still refuses a passphrase that is wrong once trimmed", async () => {
    const response = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase: ` ${PASSPHRASE}x ` }),
    });

    expect(response.status).toBe(401);
  });

  it("keeps sessions across a restart when a key path is given", async () => {
    // Without this every rebuild is a login, which is what pushes people to
    // disable auth badly. The cookie from the first process must satisfy the
    // second.
    const shared = {
      passphrase: PASSPHRASE,
      configPath: join(dir, "panel.json"),
      sessionKeyPath: join(dir, "panel.json.key"),
      sources: { cli: fakeCli(dir), envFile: join(dir, "conduit.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
      port: 0,
    };

    const first = createPanel(shared);
    const firstAddress = await first.listen();
    const login = await fetch(`http://127.0.0.1:${firstAddress.port}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase: PASSPHRASE }),
    });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    await new Promise((done) => first.server.close(() => done(undefined)));

    const second = createPanel(shared);
    const secondAddress = await second.listen();
    const carried = await fetch(`http://127.0.0.1:${secondAddress.port}/api/modules`, {
      headers: { cookie },
    });
    await new Promise((done) => second.server.close(() => done(undefined)));

    expect(carried.status).toBe(200);
  });
});

describe("panel with no front door", () => {
  let openBase: string;
  let closeOpen: () => Promise<void>;

  beforeEach(async () => {
    const { server, listen } = createPanel({
      openAccess: true,
      configPath: join(dir, "open.json"),
      sources: { cli: fakeCli(dir), envFile: join(dir, "conduit.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
      port: 0,
    });
    const address = await listen();
    openBase = `http://127.0.0.1:${address.port}`;
    closeOpen = () => new Promise((done) => server.close(() => done(undefined)));
  });

  afterEach(async () => {
    await closeOpen();
  });

  it("serves modules with no session at all", async () => {
    const response = await fetch(`${openBase}/api/modules`);

    expect(response.status).toBe(200);
  });

  it("switches a module with no session and no CSRF header", async () => {
    // With no front door there is no privilege for a forged request to borrow,
    // so demanding the header would only break the page.
    const response = await fetch(`${openBase}/api/modules/mercadona/enabled`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { modules: { id: string; enabled: boolean }[] };
    expect(body.modules.find((m) => m.id === "mercadona")?.enabled).toBe(true);
  });
});


describe("the catalogue as the place connectors are added", () => {
  it("moves a connector into Modules when it is added, and back out when removed", async () => {
    const { cookie, token } = await signIn();
    const toggle = (enabled: boolean) =>
      fetch(`${base}/api/modules/mercadona/enabled`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie, "x-conduit-token": token },
        body: JSON.stringify({ enabled }),
      });

    await toggle(true);
    const listed = (await (await fetch(`${base}/api/modules`, { headers: { cookie } })).json()) as {
      modules: { id: string; enabled: boolean }[];
    };
    expect(listed.modules.find((m) => m.id === "mercadona")?.enabled).toBe(true);
    expect(listed.modules.find((m) => m.id === "playtomic")?.enabled).toBe(false);

    await toggle(false);
    const after = (await (await fetch(`${base}/api/modules`, { headers: { cookie } })).json()) as {
      modules: { id: string; enabled: boolean }[];
    };
    expect(after.modules.find((m) => m.id === "mercadona")?.enabled).toBe(false);
  });
});

describe("writing credentials from the panel", () => {
  const KEY = "0123456789abcdef0123456789abcdef";
  let store: SecretStore;
  let vaultBase: string;
  let closeVault: () => Promise<void>;
  let vaultToken: string;
  let vaultCookie: string;

  beforeEach(async () => {
    store = SecretStore.open(join(dir, "secrets.json"), KEY);
    const { server, listen } = createPanel({
      passphrase: PASSPHRASE,
      configPath: join(dir, "vault.json"),
      secrets: store,
      sources: {
        cli: fakeCli(dir),
        envFile: join(dir, "conduit.env"),
        statusFile: join(dir, "status.json"),
        iconDir: join(dir, "icons"),
      },
      port: 0,
    });
    const address = await listen();
    vaultBase = `http://127.0.0.1:${address.port}`;
    closeVault = () => new Promise((done) => server.close(() => done(undefined)));

    const login = await fetch(`${vaultBase}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase: PASSPHRASE }),
    });
    vaultToken = ((await login.json()) as { token: string }).token;
    vaultCookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  });

  afterEach(async () => {
    await closeVault();
  });

  const save = (id: string, values: Record<string, unknown>, headers: Record<string, string> = {}) =>
    fetch(`${vaultBase}/api/modules/${id}/credentials`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: vaultCookie,
        "x-conduit-token": vaultToken,
        ...headers,
      },
      body: JSON.stringify({ values }),
    });

  it("stores what was typed, and answers with field names only", async () => {
    const response = await save("mercadona", { email: "me@example.test", password: "hunter2" });

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(JSON.parse(body).saved).toEqual(["email", "password"]);
    // Never an echo. A response carrying back the password just saved would put
    // it in a browser's history, a proxy's log and this test's output.
    expect(body).not.toContain("hunter2");
    expect(store.get("mercadona", "password")).toBe("hunter2");
  });

  it("says which values live here rather than in the environment", async () => {
    await save("mercadona", { password: "hunter2" });

    const body = (await (
      await fetch(`${vaultBase}/api/modules`, { headers: { cookie: vaultCookie } })
    ).json()) as {
      canStore: boolean;
      modules: { id: string; credentials: { name: string; set: boolean; storedHere?: boolean }[] }[];
    };
    const fields = body.modules.find((m) => m.id === "mercadona")?.credentials ?? [];

    expect(body.canStore).toBe(true);
    expect(fields.find((f) => f.name === "password")).toMatchObject({ set: true, storedHere: true });
    // The one that came from the environment file is set, but not from here.
    expect(fields.find((f) => f.name === "email")?.storedHere).toBeUndefined();
  });

  it("forgets a value when the box is cleared", async () => {
    await save("mercadona", { password: "hunter2" });
    await save("mercadona", { password: "" });

    expect(store.get("mercadona", "password")).toBeUndefined();
  });
  it("refuses a field the connector never declared", async () => {
    // Otherwise a caller could write any key into any connector's slot, and a
    // connector would read a credential nobody asked it to declare.
    const response = await save("mercadona", { smuggled: "value", password: "hunter2" });

    expect(((await response.json()) as { saved: string[] }).saved).toEqual(["password"]);
    expect(store.get("mercadona", "smuggled")).toBeUndefined();
  });

  it("lets a session restored from a cookie alone still write", async () => {
    // The failure this pins, which shipped: sessions survive a panel restart,
    // so a reloaded page is signed in without ever calling /api/login — where
    // it used to learn the CSRF value. It had none, sent an empty header, and
    // every save came back 403 with nothing on the page to explain it. The
    // session endpoint hands the value back, so a cookie is enough to recover.
    const session = (await (
      await fetch(`${vaultBase}/api/session`, { headers: { cookie: vaultCookie } })
    ).json()) as { signedIn: boolean; token?: string };

    expect(session.signedIn).toBe(true);
    expect(session.token).toBeDefined();

    const response = await fetch(`${vaultBase}/api/modules/mercadona/credentials`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: vaultCookie,
        "x-conduit-token": session.token as string,
      },
      body: JSON.stringify({ values: { password: "recovered" } }),
    });

    expect(response.status).toBe(200);
    expect(store.get("mercadona", "password")).toBe("recovered");
  });

  it("hands the value to nobody without a session", async () => {
    // It is the cookie itself. Returning it to a caller that does not have it
    // would turn the double-submit into a single one.
    const ask = async (headers: Record<string, string> = {}) =>
      (await (await fetch(`${vaultBase}/api/session`, { headers })).json()) as {
        signedIn: boolean;
        token?: string;
      };

    // No cookie at all, and — the one that matters — a cookie that is not a
    // session. Answering the second with a token would hand the value to
    // whoever asked, which is the whole of the protection.
    for (const headers of [{}, { cookie: "conduit_panel=not-a-real-session" }]) {
      const answer = await ask(headers);

      expect(answer.signedIn, JSON.stringify(headers)).toBe(false);
      expect(answer.token, JSON.stringify(headers)).toBeUndefined();
    }
  });

  it("tests the connection and reports which problem it was", async () => {
    // The fake CLI answers `check` with a refused login. What matters is that
    // the code survives the journey: "it did not work" is four different fixes.
    const response = await fetch(`${vaultBase}/api/modules/mercadona/check`, {
      method: "POST",
      headers: { cookie: vaultCookie, "x-conduit-token": vaultToken },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      module: "mercadona",
      ok: false,
      code: "auth_failed",
    });
  });

  it("refuses a check without the header, because it costs a real login", async () => {
    // A cross-site post must not be able to make this panel sign in to
    // somebody's supermarket account.
    const response = await fetch(`${vaultBase}/api/modules/mercadona/check`, {
      method: "POST",
      headers: { cookie: vaultCookie },
    });

    expect(response.status).toBe(403);
  });

  it("refuses a check with no session at all", async () => {
    expect((await fetch(`${vaultBase}/api/modules/mercadona/check`, { method: "POST" })).status).toBe(401);
  });

  it("refuses a write that carries the cookie but not the header", async () => {
    const response = await fetch(`${vaultBase}/api/modules/mercadona/credentials`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: vaultCookie },
      body: JSON.stringify({ values: { password: "hunter2" } }),
    });

    expect(response.status).toBe(403);
    expect(store.get("mercadona", "password")).toBeUndefined();
  });

  it("refuses a write with no session at all", async () => {
    const response = await fetch(`${vaultBase}/api/modules/mercadona/credentials`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ values: { password: "hunter2" } }),
    });

    expect(response.status).toBe(401);
    expect(store.get("mercadona", "password")).toBeUndefined();
  });
});

describe("a panel with no credential store", () => {
  it("refuses to save, rather than accepting and dropping it", async () => {
    // Answering 200 to a save that went nowhere is how somebody believes their
    // password is stored when it is not.
    const { cookie, token } = await signIn();

    const response = await fetch(`${base}/api/modules/mercadona/credentials`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, "x-conduit-token": token },
      body: JSON.stringify({ values: { password: "hunter2" } }),
    });

    expect(response.status).toBe(501);
  });
});


describe("saying whether a connector's field names were ever confirmed", () => {
  it("passes the date through, and its absence", async () => {
    const { cookie } = await signIn();

    const body = (await (await fetch(`${base}/api/modules`, { headers: { cookie } })).json()) as {
      modules: { id: string; verifiedAt?: string }[];
    };

    expect(body.modules.find((m) => m.id === "playtomic")?.verifiedAt).toBe("2026-09-08");
    // Absent, not "unknown" or an empty string: a connector nobody has
    // confirmed must not read as one that was checked and found fine.
    expect(body.modules.find((m) => m.id === "mercadona")?.verifiedAt).toBeUndefined();
  });
});

describe("saying how a connector signs in from a browser", () => {
  it("passes the declaration through, and its absence", async () => {
    const { cookie } = await signIn();

    const body = (await (await fetch(`${base}/api/modules`, { headers: { cookie } })).json()) as {
      modules: { id: string; oauth?: { tokenUrl: string; scopes: string[]; refreshTokenField: string } }[];
    };
    const gcal = body.modules.find((m) => m.id === "gcal");

    expect(gcal?.oauth?.tokenUrl).toBe("https://oauth2.googleapis.com/token");
    expect(gcal?.oauth?.scopes).toEqual(["https://www.googleapis.com/auth/calendar.events"]);
    expect(gcal?.oauth).toMatchObject({ extraAuthorizationParams: { prompt: "consent" } });
    // Absent where there is none: the panel decides whether to offer a sign-in
    // from the key's presence, so it must not appear as null or {}.
    expect(body.modules.find((m) => m.id === "mercadona")).not.toHaveProperty("oauth");
  });
});

describe("saying which tools carry other people's data", () => {
  it("passes the declaration through, so the panel can show it", async () => {
    const { cookie } = await signIn();

    const body = (await (await fetch(`${base}/api/modules`, { headers: { cookie } })).json()) as {
      modules: { id: string; tools: { name: string; thirdPartyData?: string[] }[] }[];
    };
    const tools = body.modules.find((m) => m.id === "mercadona")?.tools ?? [];

    expect(tools.find((t) => t.name === "mercadona_list_recipients")?.thirdPartyData).toEqual([
      "names",
      "addresses",
    ]);
    // And absent where it does not apply: a tool about only the operator must
    // not be labelled as if it were about somebody else.
    expect(tools.find((t) => t.name === "mercadona_get_customer")?.thirdPartyData).toBeUndefined();
  });
});

describe("connector artwork", () => {
  it("serves the artwork it was given, with the type the file claims", async () => {
    const response = await fetch(`${base}/icons/mercadona`);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
  });

  it("allows the page to load images, but only its own", async () => {
    // Without img-src the directive falls back to default-src 'none' and every
    // icon is blocked silently — the same failure mode that once killed the
    // sign-in button. 'self' and nothing more: the panel serves the artwork, so
    // no remote host and no data: URI needs to be permitted.
    const policy = (await fetch(base)).headers.get("content-security-policy") ?? "";

    expect(policy).toContain("img-src 'self'");
    expect(policy).not.toContain("img-src *");
  });

  it("reports which connectors have artwork, so no broken image is rendered", async () => {
    const { cookie } = await signIn();

    const body = (await (
      await fetch(`${base}/api/icons?ids=lupa,masmovil`, { headers: { cookie } })
    ).json()) as { ids: string[] };

    // mercadona has a file; the two catalog ids asked for do not.
    expect(body.ids).toEqual(["mercadona"]);
  });

  it("refuses to read outside the icon directory", async () => {
    // The id pattern admits no dot and no separator, so traversal cannot be
    // spelled in it. Pinned because a route that reads files by name is exactly
    // where this goes wrong.
    for (const attempt of [
      "/icons/../../../etc/passwd",
      "/icons/..%2f..%2fetc%2fpasswd",
      "/icons/.env",
      "/icons/mercadona.png",
    ]) {
      const response = await fetch(`${base}${attempt}`);

      expect(response.status, attempt).not.toBe(200);
    }
  });

  it("answers nothing for a connector with no artwork", async () => {
    const response = await fetch(`${base}/icons/playtomic`);

    expect(response.status).toBe(404);
  });
});

describe("panel activity", () => {
  /** Writes a status file shaped the way `conduit serve` writes one. */
  function publish(events: unknown[]): void {
    writeFileSync(
      join(dir, "status.json"),
      JSON.stringify({ startedAt: Date.now(), updatedAt: Date.now(), pid: 1, modules: [], events }),
    );
  }

  it("refuses to list the registry without a session", async () => {
    // Not a secret, but it names what this operator might be running, which is
    // not something an unauthenticated caller needs.
    expect((await fetch(`${base}/api/catalog`)).status).toBe(401);
  });

  it("refuses to describe calls without a session", async () => {
    // The events carry tool names and upstream error text, so they sit behind
    // the same door as everything else.
    const response = await fetch(`${base}/api/activity`);

    expect(response.status).toBe(401);
  });

  it("says nothing was reported rather than reporting zero calls", async () => {
    const { cookie } = await signIn();

    const body = (await (await fetch(`${base}/api/activity`, { headers: { cookie } })).json()) as {
      reported: boolean;
      events: unknown[];
    };

    // A server that never ran and a server that ran cleanly are different
    // things. Reporting the first as "0 calls" would read as "all healthy".
    expect(body.reported).toBe(false);
    expect(body.events).toEqual([]);
  });

  it("separates a mapper that stopped matching from an upstream that was down", async () => {
    publish([
      {
        at: Date.now(),
        module: "mercadona",
        tool: "mercadona_list_orders",
        outcome: "error",
        durationMs: 4,
        code: "upstream_changed",
        detail: "Keys received: count, pedidos, pagina",
      },
      {
        at: Date.now(),
        module: "mercadona",
        tool: "mercadona_get_customer",
        outcome: "error",
        durationMs: 9,
        code: "upstream_unavailable",
        detail: "The service answered 503.",
      },
      { at: Date.now(), module: "mercadona", tool: "mercadona_get_customer", outcome: "ok", durationMs: 3 },
    ]);
    const { cookie } = await signIn();

    const body = (await (await fetch(`${base}/api/activity`, { headers: { cookie } })).json()) as {
      events: unknown[];
      drift: { tool: string; detail: string }[];
    };

    expect(body.events).toHaveLength(3);
    // Only the shape change is drift. A 503 is the service having a bad day;
    // `upstream_changed` is the one that needs a person to edit a mapper.
    expect(body.drift).toHaveLength(1);
    expect(body.drift[0]?.tool).toBe("mercadona_list_orders");
    // The keys the service actually sent are the fix, so they must survive the
    // trip to the panel.
    expect(body.drift[0]?.detail).toContain("pedidos");
  });

  it("survives a status file that is being written as it is read", async () => {
    writeFileSync(join(dir, "status.json"), '{"events":[{"tool":"half');
    const { cookie } = await signIn();

    const response = await fetch(`${base}/api/activity`, { headers: { cookie } });

    expect(response.status).toBe(200);
    expect(((await response.json()) as { reported: boolean }).reported).toBe(false);
  });
  it("carries the sampled brand colours in the registry, where they belong", async () => {
    // They used to sit in the page. They now travel with the connector entry,
    // so adding a connector is adding data rather than editing the panel — and
    // they must survive the move, because they are the only thing making a
    // lettering tile recognisable.
    const { cookie } = await signIn();
    const body = (await (
      await fetch(`${base}/api/catalog`, { headers: { cookie } })
    ).json()) as { connectors: { id: string; brand?: Record<string, string> }[] };

    expect(body.connectors.find((c) => c.id === "lupa")?.brand?.["tint"]).toBe("#0098d5");
    expect(body.connectors.find((c) => c.id === "masmovil")?.brand?.["tint"]).toBe("#ffe200");
  });
});

describe("offering the source, as the licence requires", () => {
  it("shows the licence and no link when no source url is configured", async () => {
    // Pointing at somebody else's repository and calling it this version would
    // be worse than offering nothing.
    const page = await (await fetch(base)).text();

    expect(page).toContain("AGPL-3.0");
    expect(page).not.toContain('id="sourceLink"');
  });

  it("links the source of the version being served when one is configured", async () => {
    const { server, listen } = createPanel({
      openAccess: true,
      configPath: join(dir, "sourced.json"),
      sourceUrl: "https://example.test/my-fork",
      sources: {
        cli: fakeCli(dir),
        envFile: join(dir, "conduit.env"),
        statusFile: join(dir, "status.json"),
        iconDir: join(dir, "icons"),
      },
      port: 0,
    });
    const address = await listen();
    const page = await (await fetch(`http://127.0.0.1:${address.port}`)).text();
    await new Promise((done) => server.close(() => done(undefined)));

    expect(page).toContain('href="https://example.test/my-fork"');
  });

  it("escapes a source url rather than trusting it", async () => {
    // Operator configuration, not user input — but it is interpolated straight
    // into an attribute, and a value that closes the quote early would inject
    // one.
    const { server, listen } = createPanel({
      openAccess: true,
      configPath: join(dir, "evil.json"),
      sourceUrl: '" onmouseover="alert(1)',
      sources: {
        cli: fakeCli(dir),
        envFile: join(dir, "conduit.env"),
        statusFile: join(dir, "status.json"),
        iconDir: join(dir, "icons"),
      },
      port: 0,
    });
    const address = await listen();
    const page = await (await fetch(`http://127.0.0.1:${address.port}`)).text();
    await new Promise((done) => server.close(() => done(undefined)));

    // The escaped value still *reads* as "onmouseover=", harmlessly, so what
    // must be asserted is the absence of a real quote closing the attribute
    // early — not the absence of the text.
    expect(page).not.toMatch(/"\s+onmouseover\s*=/);
    expect(page).toContain("&quot; onmouseover=&quot;");
  });
});
