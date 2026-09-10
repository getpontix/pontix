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
    `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify({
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
    // The gap this closes: the page's script lives inside a template literal,
    // so it is a *string* to tsc. A stray brace typechecks clean, ships, and
    // then no script runs at all — the sign-in button is dead and the panel
    // looks like an auth problem. That shipped twice. `new Function` parses
    // without executing, which is exactly the check tsc cannot do.
    const page = await (await fetch(base)).text();
    const script = /<script>([\s\S]*?)<\/script>/.exec(page)?.[1];

    expect(script, "the page must carry a script").toBeTruthy();
    expect(() => new Function(script as string)).not.toThrow();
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

/**
 * Runs the served page's own script, which is the only way to test it.
 *
 * The script lives inside a template literal, so tsc sees a string: neither a
 * stray brace nor a swallowed backslash is a compile error. Both shipped. This
 * shim is deliberately tiny — if the page needs a DOM feature it lacks, the
 * render throws and the test says so, which still beats not looking.
 */
async function renderPage(
  pageUrl: string,
  language: string,
  /** How to get a session on `pageUrl`. A second panel signs its own cookies. */
  enter: () => Promise<{ cookie: string }> = signIn,
) {
  // Signed in first: without a session every endpoint answers 401, the page
  // shows the gate, and assertions about modules pass against an empty list.
  const { cookie } = await enter();
  const html = await (await fetch(pageUrl)).text();
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
  // Cached by id, so what the page wrote into an element can be read back.
  // Returning a fresh object each call silently discards it, which hid the nav
  // labels from these assertions entirely.
  const nodes = new Map<string, Record<string, unknown>>();
  const node = (id: string) => {
    if (!nodes.has(id)) {
      nodes.set(id, {
        classList: { toggle: () => {}, add: () => {}, remove: () => {} },
        addEventListener: () => {},
        querySelectorAll: () => [],
        querySelector: () => ({ addEventListener: () => {} }),
        textContent: "",
        innerHTML: "",
      });
    }
    return nodes.get(id) as Record<string, unknown>;
  };
  const scope = new Function(
    "document",
    "navigator",
    "window",
    "fetch",
    "setTimeout",
    "clearTimeout",
    // The render functions are handed back rather than called: the page loads
    // its data asynchronously, so nothing meaningful exists until that settles.
    `${script}\nreturn { get LANG() { return LANG; }, renderNav: renderNav,` +
      ` views: () => [modulesView(), activityView(), catalogView()] };`,
  );
  const api = scope(
    { documentElement: {}, getElementById: node, querySelectorAll: () => [] },
    { language, languages: [language] },
    { localStorage: { getItem: () => null, setItem: () => {} } },
    // A real fetch against the running panel: a stub would leave the page with
    // no modules, and every assertion about them would pass vacuously.
    (path: string, init?: RequestInit) =>
      fetch(path.startsWith("http") ? path : `${pageUrl.replace(/\/$/, "")}${path}`, {
        ...init,
        headers: { ...(init?.headers as Record<string, string>), cookie },
      }),
    () => 0,
    () => {},
  ) as { LANG: string; renderNav: () => void; views: () => string[] };

  await new Promise((done) => setTimeout(done, 400));
  api.renderNav();
  // The sidebar is written into the DOM rather than returned, so it is read
  // back out and treated as one more surface that must be translated.
  return { LANG: api.LANG, views: api.views(), nav: String(node("nav")["innerHTML"] ?? "") };
}

describe("the page in every language it speaks", () => {
  it("follows the browser's language", async () => {
    expect((await renderPage(base, "es-ES")).LANG).toBe("es");
    expect((await renderPage(base, "en-GB")).LANG).toBe("en");
    expect((await renderPage(base, "de-DE")).LANG).toBe("en");
  });

  it("leaves no placeholder unsubstituted", async () => {
    // The failure this catches: `/\{(\w+)\}/` written inside the page's
    // template literal arrives in the browser as `/{(w+)}/`, because literal
    // text there has its backslashes eaten. It parses, it runs, and every
    // count renders as "{a} of {b} enabled". Only rendering finds it.
    for (const language of ["es-ES", "en-GB"]) {
      const { views } = await renderPage(base, language);

      for (const view of views) {
        expect(view.match(/\{[a-z]+\}/g) ?? [], language).toEqual([]);
      }
    }
  });

  it("translates every surface, the sidebar included", async () => {
    const es = await renderPage(base, "es-ES");
    const en = await renderPage(base, "en-GB");

    // The sidebar is asserted separately because it is rendered into the DOM
    // rather than returned: a nav left in English passed this suite until the
    // shim started reading it back.
    for (const [surface, spanish, english] of [
      ["nav", es.nav, en.nav],
      ["views", es.views.join(" "), en.views.join(" ")],
    ] as const) {
      expect(spanish, surface).not.toBe(english);
    }
    expect(es.nav).toContain("Módulos");
    expect(es.nav).toContain("Actividad");
    expect(es.nav).toContain("Catálogo");
    expect(en.nav).toContain("Modules");
    expect(es.views.join(" ")).toContain("peticiones capturadas");
  });
});

describe("the catalogue as the place connectors are added", () => {
  it("lists every connector, installed or not, with its declared category", async () => {
    const { views } = await renderPage(base, "en-GB");
    const catalogue = views[2] as string;

    // Installed connectors and the ones with no package yet share one list: the
    // catalogue is where you decide what runs, so it cannot show only half.
    for (const id of ["mercadona", "playtomic", "lupa", "masmovil"]) {
      expect(catalogue, id).toContain(id);
    }
    // The category comes from the adapter's own manifest via conduit inspect,
    // not from a table in the panel.
    expect(catalogue).toContain("supermarket");
    expect(catalogue).toContain("sport");
  });

  it("offers an action for what is installed and none for what is not built", async () => {
    const { views } = await renderPage(base, "en-GB");
    const catalogue = views[2] as string;

    // An Add button for a connector with no package would be a lie, so the
    // unbuilt ones carry their state instead.
    expect(catalogue).toMatch(/data-id="mercadona"[\s\S]*?<button class="act add"/);
    expect(catalogue).toMatch(/data-id="lupa"[\s\S]*?<span class="pill"/);
    expect(catalogue).not.toMatch(/data-id="lupa"[\s\S]*?<button/);
  });

  it("shows nothing under Modules until something is added", async () => {
    const { views } = await renderPage(base, "en-GB");

    // Both connectors are installed but neither is enabled, so Modules is empty
    // and says where to add one rather than listing what is not running.
    expect(views[0]).toContain("Nothing added yet");
    expect(views[0]).not.toContain("CONDUIT_MERCADONA_EMAIL");
  });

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

  it("offers an empty box with something to do, not dots that look like a value", async () => {
    // A masked placeholder reads as a loaded password box, and the first thing
    // anybody does with one of those is press Save — which sends nothing, an
    // untouched box being skipped on purpose. They would believe they had
    // saved a password and not have.
    await save("mercadona", { password: "hunter2" });
    await fetch(`${vaultBase}/api/modules/mercadona/enabled`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: vaultCookie, "x-conduit-token": vaultToken },
      body: JSON.stringify({ enabled: true }),
    });

    const enter = async () => ({ cookie: vaultCookie });
    const stored = await renderPage(vaultBase, "es-ES", enter);

    expect(stored.views[0]).not.toContain("\u2022");
    expect(stored.views[0]).toContain('placeholder="escribe para reemplazar"');
    // Still never the value: a placeholder is on the page, in its markup.
    expect(stored.views[0]).not.toContain("hunter2");

    // And the same box, once forgotten, says what typing there would do
    // instead of going blank and looking broken.
    await save("mercadona", { password: "" });
    const empty = await renderPage(vaultBase, "es-ES", enter);

    expect(empty.views[0]).toContain('placeholder="escribe para guardar"');
  });

  it("refuses a field the connector never declared", async () => {
    // Otherwise a caller could write any key into any connector's slot, and a
    // connector would read a credential nobody asked it to declare.
    const response = await save("mercadona", { smuggled: "value", password: "hunter2" });

    expect(((await response.json()) as { saved: string[] }).saved).toEqual(["password"]);
    expect(store.get("mercadona", "smuggled")).toBeUndefined();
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

  it("says so on the page instead of showing boxes that go nowhere", async () => {
    const { cookie, token } = await signIn();
    await fetch(`${base}/api/modules/mercadona/enabled`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, "x-conduit-token": token },
      body: JSON.stringify({ enabled: true }),
    });

    const { views } = await renderPage(base, "en-GB");

    expect(views[0]).toContain("Set CONDUIT_SECRET_KEY to manage them here");
    expect(views[0]).not.toContain('class="cred"');
  });
});

describe("the tools table", () => {
  it("says what each tool does, in the adapter's own words", async () => {
    const { cookie, token } = await signIn();
    await fetch(`${base}/api/modules/mercadona/enabled`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, "x-conduit-token": token },
      body: JSON.stringify({ enabled: true }),
    });

    const { views } = await renderPage(base, "en-GB");

    // Column headings, so the three things are labelled rather than guessed at.
    expect(views[0]).toContain("Permissions");
    expect(views[0]).toContain("What it does");
    // The first sentence, which is the adapter's own summary.
    expect(views[0]).toContain("Get the signed-in account holder: name and email.");
    // And not the rest of it, which is written for a model and would be a wall
    // of text in a table cell.
    expect(views[0]).not.toContain("rather than a label.</td>");
  });

  it("says it in the reader's language when the adapter wrote it that way", async () => {
    // A table with translated headings and untranslated values reads broken.
    // A model still reads the English one — that is the contract; this is the
    // label, and a translation cannot change what a tool promises.
    const { cookie, token } = await signIn();
    await fetch(`${base}/api/modules/mercadona/enabled`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, "x-conduit-token": token },
      body: JSON.stringify({ enabled: true }),
    });

    const spanish = await renderPage(base, "es-ES");
    const english = await renderPage(base, "en-GB");

    expect(spanish.views[0]).toContain("Obtiene el titular de la cuenta");
    expect(spanish.views[0]).not.toContain("Get the signed-in account holder");
    expect(english.views[0]).toContain("Get the signed-in account holder");
  });

  it("falls back to the model's wording rather than leaving a blank", async () => {
    // `mercadona_list_recipients` has no Spanish. An English sentence beats an
    // empty cell, and the panel has no business inventing a translation for
    // somebody else's tool.
    const { cookie, token } = await signIn();
    await fetch(`${base}/api/modules/mercadona/enabled`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, "x-conduit-token": token },
      body: JSON.stringify({ enabled: true }),
    });

    const { views } = await renderPage(base, "es-ES");

    expect(views[0]).toContain("List who past orders were delivered to.");
  });

  it("keeps the whole description reachable rather than losing it", async () => {
    const { cookie, token } = await signIn();
    await fetch(`${base}/api/modules/mercadona/enabled`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, "x-conduit-token": token },
      body: JSON.stringify({ enabled: true }),
    });

    const { views } = await renderPage(base, "en-GB");

    // On hover, so shortening the cell does not hide anything.
    expect(views[0]).toContain('title="Get the signed-in account holder: name and email.');
    expect(views[0]).toContain("rather than a label.");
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

  it("warns on the page about the one nobody has confirmed", async () => {
    // The thing a person needs before enabling anything: these APIs publish no
    // schema, so an unconfirmed connector answers a first call with "the
    // service changed shape" about as often as not.
    const { cookie, token } = await signIn();
    for (const id of ["mercadona", "playtomic"]) {
      await fetch(`${base}/api/modules/${id}/enabled`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie, "x-conduit-token": token },
        body: JSON.stringify({ enabled: true }),
      });
    }

    const { views } = await renderPage(base, "en-GB");

    expect(views[0]).toContain("field names unconfirmed");
    expect(views[0]).toContain("conduit capture");
    // And the confirmed one says so with its date rather than staying silent.
    expect(views[0]).toContain("field names confirmed 2026-09-08");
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

  it("names the kinds on the page, not just that there are some", async () => {
    // "This tool returns personal data" is not a thing anybody can weigh.
    // Names and addresses is.
    const { cookie, token } = await signIn();
    // Modules lists what has been added, so something has to be added first.
    await fetch(`${base}/api/modules/mercadona/enabled`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, "x-conduit-token": token },
      body: JSON.stringify({ enabled: true }),
    });

    const { views } = await renderPage(base, "en-GB");

    expect(views[0]).toContain("other people&#39;s data: names, addresses");
    // And the reason, once, rather than repeated per tool.
    expect(views[0]).toContain("--allow-third-party-data");
  });

  it("names the tool the warning is about, rather than the table it sits under", async () => {
    // The note goes below the whole table, so with no name it reads as a
    // property of every row in it. On this connector that is one true warning
    // about mercadona_list_recipients and one false one about a tool that
    // returns nobody but the account holder — and a warning that covers
    // everything is one nobody can act on.
    const { cookie, token } = await signIn();
    await fetch(`${base}/api/modules/mercadona/enabled`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, "x-conduit-token": token },
      body: JSON.stringify({ enabled: true }),
    });

    const { views } = await renderPage(base, "en-GB");

    const notes = [...views[0]!.matchAll(/<p class="note">([\s\S]*?)<\/p>/g)].map((m) => m[1] ?? "");
    const about = notes.find((note) => note.includes("mercadona_list_recipients"));

    expect(about).toBeDefined();
    expect(about).toContain("is left out unless");
    expect(about).not.toContain("mercadona_get_customer");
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

  it("ships no service artwork, only its own nav icons", async () => {
    const page = await (await fetch(base)).text();

    // The rule this pins: a connector is drawn from lettering and colours
    // sampled off a real asset, never from artwork traced by hand. Three SVGs
    // is the whole nav; a fourth means someone drew a logo from memory.
    expect((page.match(/<svg/g) ?? []).length).toBe(3);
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

  it("ships a page that offers every section, and only sections with data", async () => {
    const page = await (await fetch(base)).text();

    // The nav is built in the browser, so this can only check the page declares
    // each section — not that it renders. It is here because the sections must
    // match the endpoints above: a section with no endpoint behind it is an
    // empty panel, and an endpoint with no section is unreachable data.
    for (const id of ["modules", "activity", "catalog"]) {
      expect(page).toContain(`id:"${id}"`);
    }
    // No Health section until the auth lifecycle and the limiter budget are
    // actually reported. An empty section reads as a broken one.
    expect(page).not.toContain('id:"health"');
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
