import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretStore } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPanel as createRealPanel, type PanelOptions } from "./server.js";
import { UpdateChecker } from "./updates.js";

// The default icon fetcher starts the host's Chrome and goes online for every connector icon.
// No test here is about icons (icon-route.test.ts is), so none gets it unless it asks.
function createPanel(options: PanelOptions): ReturnType<typeof createRealPanel> {
  return createRealPanel({ iconFetcher: null, ...options });
}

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

/**
 * Stands in for the CLI, so the panel never loads adapter code in a test either.
 *
 * `oauthOverride` exists because the declaration is data the panel does not
 * control: a test has to be able to hand it one it would refuse. The file is
 * named after the override's content and not its keys, so two tests overriding
 * the same key with different values get two files instead of silently
 * overwriting each other.
 */
function fakeCli(dir: string, oauthOverride: Record<string, unknown> = {}, loginSleepSeconds = 0): string {
  // The whole declaration, not its key names: a hash of the content is what
  // makes two different values two different files. `JSON.stringify` is used
  // flat, without a key filter — a filter array applies at every depth and
  // would erase a nested value, which is the collision being fixed. Writing
  // the same keys in a different order costs one extra file and nothing else.
  // A login delay folds into the same hash so a slow-login variant is its own file.
  const body = JSON.stringify(oauthOverride) + (loginSleepSeconds > 0 ? `#login-sleep-${loginSleepSeconds}` : "");
  const suffix = body === "{}" ? "" : `-${createHash("sha256").update(body).digest("hex").slice(0, 12)}`;
  const path = join(dir, `fake-pontix${suffix}`);
  writeFileSync(
    path,
    `#!/bin/sh
if [ "$1" = "check" ]; then
  # A refused login, printed and exited non-zero — the shape the real command
  # uses, so the panel is tested against it rather than against a happy path.
  echo '{"module":"'"$2"'","ok":false,"code":"auth_failed","problem":"[auth_failed] upstream rejected the credentials"}'
  exit 1
fi
if [ "$1" = "login" ]; then
${loginSleepSeconds > 0 ? `  sleep ${loginSleepSeconds}\n` : ""}  echo "Signed in. Stored refreshToken for $2."
  exit 0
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
              env: "PONTIX_MERCADONA_EMAIL",
              required: true,
              secret: false,
              description: "",
            },
            {
              name: "password",
              env: "PONTIX_MERCADONA_PASSWORD",
              required: true,
              secret: true,
              description: "",
            },
            {
              name: "baseUrl",
              env: "PONTIX_MERCADONA_BASE_URL",
              required: false,
              secret: false,
              description: "",
              testOnly: true,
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
              env: "PONTIX_PLAYTOMIC_EMAIL",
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
              env: "PONTIX_GCAL_CLIENT_ID",
              required: true,
              secret: false,
              description: "",
            },
            {
              name: "clientSecret",
              env: "PONTIX_GCAL_CLIENT_SECRET",
              required: true,
              secret: true,
              description: "",
            },
            {
              name: "refreshToken",
              env: "PONTIX_GCAL_REFRESH_TOKEN",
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
            ...oauthOverride,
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
  dir = mkdtempSync(join(tmpdir(), "pontix-panel-"));
  writeFileSync(join(dir, "pontix.env"), "PONTIX_MERCADONA_EMAIL=me@example.test\n");
  mkdirSync(join(dir, "icons"), { recursive: true });
  // A real PNG header, so the type served is the type asked for.
  writeFileSync(join(dir, "icons", "mercadona.png"), Buffer.from("89504e470d0a1a0a", "hex"));
  // The panel's own catalogue holds only what can be installed; these tests
  // need connectors with no adapter and with sampled brand colours.
  writeFileSync(
    join(dir, "catalog.json"),
    JSON.stringify({
      connectors: [
        { id: "lupa", name: "Lupa Supermercados", category: "supermarket", status: "planned", brand: { tint: "#0098d5", tint2: "#e37900", ink: "#ffffff", mark: "l" } },
        { id: "masmovil", name: "MasMovil", category: "telco", status: "planned", brand: { tint: "#ffe200", ink: "#000000", mark: "MM" } },
      ],
    }),
  );

  const { server, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: join(dir, "panel.json"),
    catalogPath: join(dir, "catalog.json"),
    sources: { cli: fakeCli(dir), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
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

  it("serves the tab icon as an image from this origin, script-free", async () => {
    const response = await fetch(`${base}/favicon.svg`);

    expect(response.status).toBe(200);
    // Served as SVG it is a document a browser parses, so it may carry nothing
    // that runs.
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    const body = await response.text();
    expect(body).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(body).not.toMatch(/<script|\son[a-z]+=|href=/i);
  });

  it("carries no inline script at all, which is what lets the policy forbid them", async () => {
    const html = await (await fetch(base)).text();

    expect(html).toContain('<script type="module" src="/app/main.js">');
    expect(html.match(/<script/g) ?? []).toHaveLength(1);
    // The nav icons moved into the bundle with the code that renders them. The
    // one piece of artwork left in the markup is the static brand mark, and an
    // SVG is a place a script can hide: it may carry neither a script element
    // nor an event-handler attribute.
    expect(html.match(/<svg/g) ?? []).toHaveLength(3);
    for (const svg of html.match(/<svg[\s\S]*?<\/svg>/g) ?? []) {
      expect(svg).not.toMatch(/<script|\son[a-z]+=/i);
    }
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
    expect(mercadona?.credentials.find((f) => f.env === "PONTIX_MERCADONA_EMAIL")?.set).toBe(true);
    expect(mercadona?.credentials.find((f) => f.env === "PONTIX_MERCADONA_PASSWORD")?.set).toBe(false);
    // The email is present in the file; its value must not be in the response.
    expect(body).not.toContain("me@example.test");
    // One required variable is missing, so the module is not configured.
    expect(mercadona?.configured).toBe(false);
  });

  it("switches a module on and reports it back as enabled", async () => {
    const { cookie, token } = await signIn();

    const response = await fetch(`${base}/api/modules/mercadona/enabled`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-pontix-token": token },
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
      headers: { cookie, "content-type": "application/json", "x-pontix-token": token },
      body: JSON.stringify({ enabled: true }),
    });

    expect(response.status).toBe(404);
  });

  describe("consent for a tool that returns other people's data", () => {
    const consent = (headers: Record<string, string>, body: unknown, id = "mercadona") =>
      fetch(`${base}/api/modules/${id}/consent`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    const stored = () => JSON.parse(readFileSync(join(dir, "panel.json"), "utf8")) as Record<string, unknown>;
    type Listed = { modules: Array<{ id: string; tools: Array<{ name: string; consent?: string }> }> };
    const stateOf = (answer: Listed) =>
      answer.modules.find((m) => m.id === "mercadona")?.tools.find((t) => t.name === "mercadona_list_recipients")?.consent;

    it("requires a session", async () => {
      const response = await consent({}, { tool: "list_recipients", allowed: true });

      expect(response.status).toBe(401);
    });

    it("refuses a cookie without the header", async () => {
      const { cookie } = await signIn();

      const response = await consent({ cookie }, { tool: "list_recipients", allowed: true });

      expect(response.status).toBe(403);
      expect(((await response.json()) as { error: string }).error).toBe("csrf_check_failed");
    });

    it("answers 404 for an unknown module or tool", async () => {
      const { cookie, token } = await signIn();
      const headers = { cookie, "x-pontix-token": token };

      expect((await consent(headers, { tool: "list_recipients", allowed: true }, "nothing")).status).toBe(404);
      expect((await consent(headers, { tool: "nope", allowed: true })).status).toBe(404);
      // The qualified name is not the key: consent is stored under the adapter's own.
      expect((await consent(headers, { tool: "mercadona_list_recipients", allowed: true })).status).toBe(404);
    });

    it("answers 400 for a tool that declares no third-party data, and for a malformed body", async () => {
      const { cookie, token } = await signIn();
      const headers = { cookie, "x-pontix-token": token };

      expect((await consent(headers, { tool: "get_customer", allowed: true })).status).toBe(400);
      expect((await consent(headers, { tool: "list_recipients" })).status).toBe(400);
      // Nothing was written for a refused request.
      expect(existsSync(join(dir, "panel.json"))).toBe(false);
    });

    it("stores the kinds the tool declares now, never the ones in the request", async () => {
      const { cookie, token } = await signIn();
      const headers = { cookie, "x-pontix-token": token };

      const response = await consent(headers, { tool: "list_recipients", allowed: true, kinds: ["everything"] });

      expect(response.status).toBe(200);
      expect(stateOf((await response.json()) as Listed)).toBe("allowed");
      expect(stored()["thirdPartyConsent"]).toEqual({ mercadona: { list_recipients: ["names", "addresses"] } });
    });

    it("shows a stored consent that no longer covers the declared kinds as stale", async () => {
      const { cookie, token } = await signIn();
      writeFileSync(
        join(dir, "panel.json"),
        JSON.stringify({ enabled: [], thirdPartyConsent: { mercadona: { list_recipients: ["names"] } } }),
      );

      const listed = (await (await fetch(`${base}/api/modules`, { headers: { cookie, "x-pontix-token": token } })).json()) as Listed;

      expect(stateOf(listed)).toBe("stale");
    });

    describe("when panel.json cannot be read", () => {
      const CORRUPT = '{"enabled": ["mercadona"], "thirdPartyConsent": {';
      const toggleOn = (headers: Record<string, string>) =>
        fetch(`${base}/api/modules/mercadona/enabled`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ enabled: true }),
        });
      const bytes = () => readFileSync(join(dir, "panel.json"), "utf8");

      it("refuses a consent change with config_unreadable and leaves the file as it was", async () => {
        const { cookie, token } = await signIn();
        writeFileSync(join(dir, "panel.json"), CORRUPT);

        const response = await consent({ cookie, "x-pontix-token": token }, { tool: "list_recipients", allowed: true });

        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ error: "config_unreadable", file: "panel.json" });
        expect(bytes()).toBe(CORRUPT);
      });

      it("refuses a module switch with config_unreadable and leaves the file as it was", async () => {
        const { cookie, token } = await signIn();
        writeFileSync(join(dir, "panel.json"), CORRUPT);

        const response = await toggleOn({ cookie, "x-pontix-token": token });

        expect(response.status).toBe(409);
        expect(((await response.json()) as { error: string }).error).toBe("config_unreadable");
        expect(bytes()).toBe(CORRUPT);
      });

      it("still lists the modules, and says the file is unreadable without showing it", async () => {
        const { cookie, token } = await signIn();
        writeFileSync(join(dir, "panel.json"), CORRUPT);

        const response = await fetch(`${base}/api/modules`, { headers: { cookie, "x-pontix-token": token } });
        const body = (await response.json()) as { modules: unknown[]; configUnreadable?: string };

        expect(response.status).toBe(200);
        expect(body.configUnreadable).toBe("panel.json");
        expect(body.modules.length).toBeGreaterThan(0);
        expect(JSON.stringify(body)).not.toContain("thirdPartyConsent\": {");
      });

      it("says nothing of the sort for a missing or valid file, and writes as before", async () => {
        const { cookie, token } = await signIn();
        const headers = { cookie, "x-pontix-token": token };
        const flag = async () =>
          ((await (await fetch(`${base}/api/modules`, { headers })).json()) as { configUnreadable?: string }).configUnreadable;

        expect(await flag()).toBeUndefined();
        expect((await toggleOn(headers)).status).toBe(200);
        expect(await flag()).toBeUndefined();
        expect(stored()["enabled"]).toEqual(["mercadona"]);
      });

      it("writes again once the file is fixed", async () => {
        const { cookie, token } = await signIn();
        const headers = { cookie, "x-pontix-token": token };
        writeFileSync(join(dir, "panel.json"), CORRUPT);
        expect((await toggleOn(headers)).status).toBe(409);

        writeFileSync(join(dir, "panel.json"), "{}");

        expect((await toggleOn(headers)).status).toBe(200);
        expect(stored()["enabled"]).toEqual(["mercadona"]);
      });
    });

    it("revokes, and leaves what was enabled alone", async () => {
      const { cookie, token } = await signIn();
      const headers = { cookie, "x-pontix-token": token };
      await fetch(`${base}/api/modules/mercadona/enabled`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      });
      await consent(headers, { tool: "list_recipients", allowed: true });
      expect(stored()["enabled"]).toEqual(["mercadona"]);

      const response = await consent(headers, { tool: "list_recipients", allowed: false });

      expect(stateOf((await response.json()) as Listed)).toBe("none");
      expect(stored()).toEqual({ enabled: ["mercadona"] });
    });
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
      sources: { cli: fakeCli(dir), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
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

describe("sign-in browser view address", () => {
  async function modulesWith(loginViewUrl?: string): Promise<{ loginViewUrl?: string }> {
    const { server, listen } = createPanel({
      openAccess: true,
      configPath: join(dir, "view.json"),
      sources: { cli: fakeCli(dir), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
      port: 0,
      ...(loginViewUrl === undefined ? {} : { loginViewUrl }),
    });
    const address = await listen();
    try {
      return (await (await fetch(`http://127.0.0.1:${address.port}/api/modules`)).json()) as { loginViewUrl?: string };
    } finally {
      await new Promise((done) => server.close(() => done(undefined)));
    }
  }

  it("hands the page the address of the sign-in browser when one is configured", async () => {
    expect((await modulesWith("http://localhost:3000/")).loginViewUrl).toBe("http://localhost:3000/");
  });

  it("says nothing about one when none is configured", async () => {
    expect(await modulesWith()).not.toHaveProperty("loginViewUrl");
  });

  it("hands the signed-in page the address with the viewer's login, and a signed-out request nothing", async () => {
    const { server, listen } = createPanel({
      passphrase: "correct horse battery",
      configPath: join(dir, "view-login.json"),
      sources: { cli: fakeCli(dir), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
      port: 0,
      loginViewUrl: "http://localhost:3000/",
      loginViewOpenUrl: "http://pontix:s3cret@localhost:3000/",
    });
    const address = await listen();
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const signedOut = await fetch(`${base}/api/modules`);
      expect(signedOut.status).toBe(401);
      expect(await signedOut.text()).not.toContain("s3cret");

      const login = await fetch(`${base}/api/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ passphrase: "correct horse battery" }),
      });
      const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const signedIn = (await (await fetch(`${base}/api/modules`, { headers: { cookie } })).json()) as {
        loginViewUrl?: string;
        loginViewOpenUrl?: string;
      };
      expect(signedIn.loginViewUrl).toBe("http://localhost:3000/");
      expect(signedIn.loginViewOpenUrl).toBe("http://pontix:s3cret@localhost:3000/");
    } finally {
      await new Promise((done) => server.close(() => done(undefined)));
    }
  });
});

describe("panel with no front door", () => {
  let openBase: string;
  let closeOpen: () => Promise<void>;

  beforeEach(async () => {
    const { server, listen } = createPanel({
      openAccess: true,
      configPath: join(dir, "open.json"),
      sources: { cli: fakeCli(dir), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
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
        headers: { "content-type": "application/json", cookie, "x-pontix-token": token },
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
        envFile: join(dir, "pontix.env"),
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
        "x-pontix-token": vaultToken,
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

  it("refuses a test-only field even when the connector declares it", async () => {
    // A stale page or a crafted request must not store a host override: it
    // decides where the person's credentials are sent.
    const response = await save("mercadona", { baseUrl: "http://evil.test", password: "hunter2" });

    expect(((await response.json()) as { saved: string[] }).saved).toEqual(["password"]);
    expect(store.get("mercadona", "baseUrl")).toBeUndefined();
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
        "x-pontix-token": session.token as string,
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
    for (const headers of [{}, { cookie: "pontix_panel=not-a-real-session" }]) {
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
      headers: { cookie: vaultCookie, "x-pontix-token": vaultToken },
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
      headers: { "content-type": "application/json", cookie, "x-pontix-token": token },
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

describe("signing in from the browser", () => {
  const KEY = "0123456789abcdef0123456789abcdef";
  const CLIENT_ID = "client-id.apps.example.test";
  const TOKEN_URL = "https://oauth2.googleapis.com/token";
  const realFetch = globalThis.fetch;
  let store: SecretStore;
  let oauthBase: string;
  let closeOauth: () => Promise<void>;
  let token: string;
  let cookie: string;
  /** What the panel posted to the token endpoint, as the endpoint would have seen it. */
  let exchanges: URLSearchParams[];
  let tokenResponse: () => Response;

  beforeEach(async () => {
    store = SecretStore.open(join(dir, "oauth-secrets.json"), KEY);
    exchanges = [];
    tokenResponse = () => new Response(JSON.stringify({ access_token: "a", refresh_token: "refresh-from-google" }));
    // Only the token endpoint is faked. The test talks to the panel with the
    // same global `fetch`, so a blanket stub would swallow its own requests.
    vi.stubGlobal("fetch", (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(input) === TOKEN_URL) {
        exchanges.push(new URLSearchParams(String(init?.body)));
        return Promise.resolve(tokenResponse());
      }
      return realFetch(input, init);
    });

    const { server, listen } = createPanel({
      passphrase: PASSPHRASE,
      configPath: join(dir, "oauth.json"),
      secrets: store,
      sources: {
        cli: fakeCli(dir),
        envFile: join(dir, "pontix.env"),
        statusFile: join(dir, "status.json"),
        iconDir: join(dir, "icons"),
      },
      port: 0,
    });
    const address = await listen();
    oauthBase = `http://127.0.0.1:${address.port}`;
    closeOauth = () => new Promise((done) => server.close(() => done(undefined)));

    const login = await realFetch(`${oauthBase}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase: PASSPHRASE }),
    });
    token = ((await login.json()) as { token: string }).token;
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  });

  afterEach(async () => {
    await closeOauth();
    vi.unstubAllGlobals();
  });

  const start = (id: string, headers: Record<string, string> = { cookie, "x-pontix-token": token }) =>
    fetch(`${oauthBase}/api/modules/${id}/oauth/start`, { method: "POST", headers });

  /** Begins a sign-in and returns what the browser would be sent to. */
  async function begin(id = "gcal"): Promise<URL> {
    const response = await start(id);
    expect(response.status).toBe(200);
    return new URL(((await response.json()) as { url: string }).url);
  }

  /** The request the provider's redirect makes: cross-site, so no cookie. */
  const callback = (query: Record<string, string>) =>
    fetch(`${oauthBase}/oauth/callback?${new URLSearchParams(query)}`, { redirect: "manual" });

  describe("starting", () => {
    it("builds the authorization URL from the declaration and the credential the operator pasted", async () => {
      store.set("gcal", "clientId", CLIENT_ID);

      const url = await begin();

      expect(`${url.origin}${url.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
      expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
      expect(url.searchParams.get("response_type")).toBe("code");
      expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/calendar.events");
      expect(url.searchParams.get("prompt")).toBe("consent");
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
      // The port the panel really bound, not one read off a header.
      expect(url.searchParams.get("redirect_uri")).toBe(`${oauthBase}/oauth/callback`);
    });

    it("hands the page the URL and nothing else, so the verifier never leaves the panel", async () => {
      store.set("gcal", "clientId", CLIENT_ID);

      const response = await start("gcal");
      const text = await response.text();
      const url = new URL((JSON.parse(text) as { url: string }).url);
      // The state rides inside the URL because the browser has to carry it to
      // the provider and back. The verifier is the half that makes a stolen
      // code useless, so it goes only to the token endpoint — seen here by
      // finishing the flow and reading what the endpoint received.
      await callback({ code: "the-code", state: url.searchParams.get("state") ?? "" });
      const verifier = exchanges[0]?.get("code_verifier") ?? "";

      expect(Object.keys(JSON.parse(text))).toEqual(["url"]);
      expect(verifier).not.toBe("");
      expect(text).not.toContain(verifier);
    });

    it("says the credential store is missing rather than starting a flow that cannot finish", async () => {
      const session = await signIn();

      const response = await fetch(`${base}/api/modules/gcal/oauth/start`, {
        method: "POST",
        headers: { cookie: session.cookie, "x-pontix-token": session.token },
      });

      expect(response.status).toBe(501);
      expect(await response.json()).toEqual({ error: "no_credential_store" });
    });

    it("refuses a start that carries the cookie but not the header", async () => {
      store.set("gcal", "clientId", CLIENT_ID);

      const response = await start("gcal", { cookie });

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "csrf_check_failed" });
    });

    it("refuses a start with no session at all", async () => {
      const response = await start("gcal", {});

      expect(response.status).toBe(401);
    });

    it("names the field when the client id has not been pasted yet", async () => {
      const response = await start("gcal");

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "client_id_missing", field: "clientId" });
    });

    it("answers 404 for a connector that declares no browser sign-in", async () => {
      const response = await start("mercadona");

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "no_oauth" });
    });

    it("answers 404 for a connector that does not exist", async () => {
      const response = await start("nothing");

      expect(response.status).toBe(404);
    });

    it("refuses a declaration naming an endpoint it would not send a credential to", async () => {
      // The unit tests prove `checkEndpoints` throws. This proves the route
      // calls it, and calls it before any state exists to be redeemed later.
      const panel = createPanel({
        openAccess: true,
        configPath: join(dir, "cleartext.json"),
        secrets: store,
        sources: {
          cli: fakeCli(dir, { authorizationUrl: "http://accounts.example.test/auth" }),
          envFile: join(dir, "pontix.env"),
          statusFile: join(dir, "status.json"),
          iconDir: join(dir, "icons"),
        },
        port: 0,
      });
      const { port: bound } = await panel.listen();
      const server = panel.server;
      store.set("gcal", "clientId", CLIENT_ID);

      const started = await realFetch(`http://127.0.0.1:${bound}/api/modules/gcal/oauth/start`, { method: "POST" });
      const body = (await started.json()) as { error: string; reason: string };
      await new Promise((done) => server.close(() => done(undefined)));

      expect(started.status).toBe(500);
      expect(body.error).toBe("bad_oauth_declaration");
      expect(body.reason).toMatch(/https/);
    });

    it("answers 404 for a connector whose redirect is a custom scheme, which the CLI login owns", async () => {
      // A fixed custom-scheme redirect is captured by the CLI's driven browser,
      // not by this HTTP callback, so the panel declines to start the flow.
      const panel = createPanel({
        openAccess: true,
        configPath: join(dir, "custom-scheme.json"),
        secrets: store,
        sources: {
          cli: fakeCli(dir, { redirectUri: "com.example.app://callback" }),
          envFile: join(dir, "pontix.env"),
          statusFile: join(dir, "status.json"),
          iconDir: join(dir, "icons"),
        },
        port: 0,
      });
      const { port: bound } = await panel.listen();
      const server = panel.server;
      store.set("gcal", "clientId", CLIENT_ID);

      const started = await realFetch(`http://127.0.0.1:${bound}/api/modules/gcal/oauth/start`, { method: "POST" });
      const body = await started.json();
      await new Promise((done) => server.close(() => done(undefined)));

      expect(started.status).toBe(404);
      expect(body).toEqual({ error: "no_oauth" });
    });

    describe("logging in through the CLI", () => {
      const login = (id: string, headers: Record<string, string> = { cookie, "x-pontix-token": token }) =>
        fetch(`${oauthBase}/api/modules/${id}/login`, { method: "POST", headers });

      /** A panel whose gcal fixture declares a custom-scheme redirect. */
      async function custom(run: (base: string, headers: Record<string, string>) => Promise<void>): Promise<void> {
        const panel = createPanel({
          passphrase: PASSPHRASE,
          configPath: join(dir, "custom-login.json"),
          secrets: store,
          sources: {
            cli: fakeCli(dir, { redirectUri: "com.example.app://callback" }),
            envFile: join(dir, "pontix.env"),
            statusFile: join(dir, "status.json"),
            iconDir: join(dir, "icons"),
          },
          port: 0,
        });
        const { port: bound } = await panel.listen();
        const root = `http://127.0.0.1:${bound}`;
        try {
          const signedIn = await realFetch(`${root}/api/login`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ passphrase: PASSPHRASE }),
          });
          const customToken = ((await signedIn.json()) as { token: string }).token;
          const customCookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
          await run(root, { cookie: customCookie, "x-pontix-token": customToken });
        } finally {
          await new Promise((done) => panel.server.close(() => done(undefined)));
        }
      }

      it("runs the CLI login for a custom-scheme connector and reports success", async () => {
        await custom(async (root, headers) => {
          const response = await realFetch(`${root}/api/modules/gcal/login`, { method: "POST", headers });

          expect(response.status).toBe(200);
          expect(await response.json()).toEqual({ ok: true });
        });
      });

      it("refuses a connector with an HTTP redirect, which /oauth/start owns", async () => {
        const response = await login("gcal");

        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: "use_http_oauth" });
      });

      it("refuses a connector that declares no oauth", async () => {
        const response = await login("mercadona");

        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: "no_oauth" });
      });

      it("refuses without the header, because it opens a browser and stores a credential", async () => {
        expect((await login("gcal", { cookie })).status).toBe(403);
      });

      it("refuses with no session at all", async () => {
        expect((await login("gcal", {})).status).toBe(401);
      });

      it("refuses an unknown module", async () => {
        const response = await login("unknownconnector");

        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: "unknown_module" });
      });

      it("refuses a second login for the same module while one is in flight", async () => {
        // A slow fake login holds the in-flight slot so the second request
        // arrives while the first is still running — the state the guard exists
        // for, since each login opens a browser on the host.
        const panel = createPanel({
          passphrase: PASSPHRASE,
          configPath: join(dir, "concurrent-login.json"),
          secrets: store,
          sources: {
            cli: fakeCli(dir, { redirectUri: "com.example.app://callback" }, 2),
            envFile: join(dir, "pontix.env"),
            statusFile: join(dir, "status.json"),
            iconDir: join(dir, "icons"),
          },
          port: 0,
        });
        const { port: bound } = await panel.listen();
        const root = `http://127.0.0.1:${bound}`;
        try {
          const signedIn = await realFetch(`${root}/api/login`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ passphrase: PASSPHRASE }),
          });
          const headers = {
            cookie: (signedIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "",
            "x-pontix-token": ((await signedIn.json()) as { token: string }).token,
          };
          const url = `${root}/api/modules/gcal/login`;
          const first = realFetch(url, { method: "POST", headers });
          await new Promise((wait) => setTimeout(wait, 300));
          const second = await realFetch(url, { method: "POST", headers });

          expect(second.status).toBe(409);
          expect(await second.json()).toEqual({ error: "login_in_progress" });

          const firstDone = await first;
          expect(firstDone.status).toBe(200);
          expect(await firstDone.json()).toEqual({ ok: true });

          // The slot is released once the first finishes, not leaked: a fresh
          // login for the same module now runs instead of answering 409.
          const afterDone = await realFetch(url, { method: "POST", headers });
          expect(afterDone.status).toBe(200);
          expect(await afterDone.json()).toEqual({ ok: true });
        } finally {
          await new Promise((done) => panel.server.close(() => done(undefined)));
        }
      }, 10_000);
    });

    it("answers 503 until the panel knows which port it is on", async () => {
      // Started through the raw server, bypassing the wrapper that records the
      // bound address, which is the state this guard exists for.
      const { server } = createPanel({
        openAccess: true,
        configPath: join(dir, "unbound.json"),
        secrets: store,
        sources: { cli: fakeCli(dir), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
        port: 0,
      });
      await new Promise<void>((ready) => server.listen(0, "127.0.0.1", () => ready()));
      const port = (server.address() as { port: number }).port;
      store.set("gcal", "clientId", CLIENT_ID);

      const started = await realFetch(`http://127.0.0.1:${port}/api/modules/gcal/oauth/start`, { method: "POST" });
      const called = await realFetch(`http://127.0.0.1:${port}/oauth/callback?code=c&state=s`);
      await new Promise((done) => server.close(() => done(undefined)));

      expect(started.status).toBe(503);
      expect(called.status).toBe(503);
    });
  });

  describe("coming back", () => {
    beforeEach(() => {
      store.set("gcal", "clientId", CLIENT_ID);
      store.set("gcal", "clientSecret", "client-secret-value");
    });

    it("stores the refresh token under the declared field of that module, and nothing else", async () => {
      const url = await begin();
      const set = vi.spyOn(store, "set");

      const response = await callback({ code: "the-code", state: url.searchParams.get("state") ?? "" });

      expect(response.status).toBe(200);
      expect(set.mock.calls).toEqual([["gcal", "refreshToken", "refresh-from-google", undefined]]);
      expect(store.get("gcal", "refreshToken")).toBe("refresh-from-google");
      expect(store.modules()).toEqual(["gcal"]);
    });

    it("needs no session, because the provider's redirect cannot carry one", async () => {
      const url = await begin();

      // `callback` sends no cookie and no header: exactly what a cross-site
      // navigation does to a `SameSite=Strict` cookie.
      const response = await callback({ code: "the-code", state: url.searchParams.get("state") ?? "" });

      expect(response.status).toBe(200);
    });

    it("answers a page a browser can show, and puts none of the secrets in it", async () => {
      const url = await begin();
      const state = url.searchParams.get("state") ?? "";

      const response = await callback({ code: "the-code-123", state });
      const text = await response.text();

      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(text).toMatch(/close this tab/i);
      for (const secret of ["the-code-123", state, "refresh-from-google", "client-secret-value"]) {
        expect(text).not.toContain(secret);
      }
      expect(text).not.toMatch(/<script/i);
    });

    it("exchanges with the redirect URI the authorization request carried, byte for byte", async () => {
      const url = await begin();

      await callback({ code: "the-code", state: url.searchParams.get("state") ?? "" });

      expect(exchanges).toHaveLength(1);
      expect(exchanges[0]?.get("redirect_uri")).toBe(url.searchParams.get("redirect_uri"));
      expect(exchanges[0]?.get("grant_type")).toBe("authorization_code");
      expect(exchanges[0]?.get("code")).toBe("the-code");
      expect(exchanges[0]?.get("client_id")).toBe(CLIENT_ID);
      expect(exchanges[0]?.get("client_secret")).toBe("client-secret-value");
    });

    it("proves the verifier whose challenge the authorization request carried", async () => {
      const url = await begin();

      await callback({ code: "the-code", state: url.searchParams.get("state") ?? "" });

      const verifier = exchanges[0]?.get("code_verifier") ?? "";
      expect(createHash("sha256").update(verifier).digest("base64url")).toBe(url.searchParams.get("code_challenge"));
    });

    it("leaves the client secret out when none was pasted", async () => {
      store.forget("gcal", "clientSecret");
      const url = await begin();

      await callback({ code: "the-code", state: url.searchParams.get("state") ?? "" });

      expect(exchanges[0]?.has("client_secret")).toBe(false);
    });

    it("writes nothing for a state it never issued, and says so", async () => {
      const set = vi.spyOn(store, "set");

      const response = await callback({ code: "the-code", state: "made-up-by-someone" });

      expect(response.status).toBe(400);
      expect(await response.text()).toMatch(/already (been )?used|expired/i);
      expect(set).not.toHaveBeenCalled();
      expect(exchanges).toHaveLength(0);
    });

    it("writes nothing when there is no state at all", async () => {
      const set = vi.spyOn(store, "set");

      const response = await callback({ code: "the-code" });

      expect(response.status).toBe(400);
      expect(set).not.toHaveBeenCalled();
    });

    it("redeems a state once: a replay of the same link writes nothing", async () => {
      const state = (await begin()).searchParams.get("state") ?? "";
      expect((await callback({ code: "first", state })).status).toBe(200);
      const set = vi.spyOn(store, "set");

      const replay = await callback({ code: "second", state });

      expect(replay.status).toBe(400);
      expect(set).not.toHaveBeenCalled();
      expect(exchanges).toHaveLength(1);
    });

    it("burns the state even when the exchange then fails", async () => {
      tokenResponse = () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      const state = (await begin()).searchParams.get("state") ?? "";
      await callback({ code: "stale", state });
      tokenResponse = () => new Response(JSON.stringify({ refresh_token: "should-never-land" }));
      const set = vi.spyOn(store, "set");

      const retry = await callback({ code: "again", state });

      expect(retry.status).toBe(400);
      expect(set).not.toHaveBeenCalled();
    });

    it("says so, and writes nothing, when the provider returns no refresh token", async () => {
      tokenResponse = () => new Response(JSON.stringify({ access_token: "a", expires_in: 3599 }));
      const state = (await begin()).searchParams.get("state") ?? "";
      const set = vi.spyOn(store, "set");

      const response = await callback({ code: "the-code", state });

      expect(response.status).toBe(502);
      expect(await response.text()).toMatch(/no refresh token/i);
      expect(set).not.toHaveBeenCalled();
    });

    it("says the provider refused, with its error code, and writes nothing", async () => {
      tokenResponse = () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      const state = (await begin()).searchParams.get("state") ?? "";
      const set = vi.spyOn(store, "set");

      const response = await callback({ code: "the-code", state });
      const text = await response.text();

      expect(response.status).toBe(502);
      expect(text).toContain("invalid_grant");
      expect(set).not.toHaveBeenCalled();
    });

    it("reports a refusal at the provider without exchanging anything", async () => {
      const state = (await begin()).searchParams.get("state") ?? "";
      const set = vi.spyOn(store, "set");

      const response = await callback({ error: "access_denied", state });

      expect(response.status).toBe(400);
      expect(await response.text()).toContain("access_denied");
      expect(exchanges).toHaveLength(0);
      expect(set).not.toHaveBeenCalled();
    });

    it("burns the state on a refusal too, so the link cannot be used afterwards", async () => {
      const state = (await begin()).searchParams.get("state") ?? "";
      await callback({ error: "access_denied", state });
      const set = vi.spyOn(store, "set");

      const retry = await callback({ code: "late", state });

      expect(retry.status).toBe(400);
      expect(set).not.toHaveBeenCalled();
    });

    it("does not reflect an error string it cannot vouch for", async () => {
      const state = (await begin()).searchParams.get("state") ?? "";

      const response = await callback({ error: "<img src=x onerror=alert(1)>", state });

      expect(await response.text()).not.toContain("<img");
    });

    it("does not reflect anything from a request whose state is unknown", async () => {
      const response = await callback({ error: "attacker-chosen-words", state: "unknown" });

      expect(await response.text()).not.toContain("attacker-chosen-words");
    });

    it("refuses a state that has expired", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const state = (await begin()).searchParams.get("state") ?? "";
        vi.setSystemTime(Date.now() + 10 * 60 * 1000 + 1000);
        const set = vi.spyOn(store, "set");

        const response = await callback({ code: "the-code", state });

        expect(response.status).toBe(400);
        expect(set).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("with no front door", () => {
    it("starts without a session or a header, as the other writes do", async () => {
      // There is no cookie to compare a header with in this mode, so an
      // unconditional CSRF check would make the route unusable here.
      const open = createPanel({
        openAccess: true,
        configPath: join(dir, "open-oauth.json"),
        secrets: store,
        sources: { cli: fakeCli(dir), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
        port: 0,
      });
      const address = await open.listen();
      store.set("gcal", "clientId", CLIENT_ID);

      const response = await realFetch(`http://127.0.0.1:${address.port}/api/modules/gcal/oauth/start`, { method: "POST" });
      await new Promise((done) => open.server.close(() => done(undefined)));

      expect(response.status).toBe(200);
    });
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
  /** Writes a status file shaped the way `pontix serve` writes one. */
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

  it("lists persisted calls after a restart, and keeps drift to this run", async () => {
    // A fresh run has no events; the audit still has the calls from before.
    publish([]);
    const old = Date.now() - 3 * 86_400_000;
    writeFileSync(
      join(dir, "audit.jsonl"),
      [
        { ts: new Date(old).toISOString(), source: "connector", module: "mercadona", tool: "mercadona_list_orders", outcome: "error", durationMs: 4, errorCode: "upstream_changed" },
        { ts: new Date(old + 1000).toISOString(), source: "connector", module: "mercadona", tool: "mercadona_get_customer", outcome: "ok", durationMs: 3 },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
    const { cookie } = await signIn();

    const body = (await (await fetch(`${base}/api/activity`, { headers: { cookie } })).json()) as {
      events: { tool: string; code?: string }[];
      drift: unknown[];
    };

    expect(body.events.map((e) => e.tool)).toEqual(["mercadona_get_customer", "mercadona_list_orders"]);
    expect(body.events[1]?.code).toBe("upstream_changed");
    // An old upstream_changed must not raise the red alert again.
    expect(body.drift).toEqual([]);
  });

  it("does not list a call twice when it is in this run and in the audit", async () => {
    const at = Date.now();
    publish([{ at, module: "mercadona", tool: "t", outcome: "ok", durationMs: 2 }]);
    writeFileSync(
      join(dir, "audit.jsonl"),
      JSON.stringify({ ts: new Date(at).toISOString(), source: "connector", module: "mercadona", tool: "t", outcome: "ok", durationMs: 2 }) + "\n",
    );
    const { cookie } = await signIn();

    const body = (await (await fetch(`${base}/api/activity`, { headers: { cookie } })).json()) as { events: unknown[] };

    expect(body.events).toHaveLength(1);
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
        envFile: join(dir, "pontix.env"),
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
        envFile: join(dir, "pontix.env"),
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

describe("GET /api/updates", () => {
  /** A CLI whose inspect names packages and versions, as the real one now does. */
  function versionedCli(): string {
    const path = join(dir, "versioned-pontix");
    const module = (id: string, version: string, install: string) => ({
      id,
      package: `@pontix/adapter-${id}`,
      version,
      install,
      displayName: id,
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: [],
      tools: [],
    });
    writeFileSync(
      path,
      `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify({ modules: [module("alpha", "0.1.0", "npm"), module("beta", "0.5.0", "checkout")] })}\nJSON\n`,
      { mode: 0o755 },
    );
    return path;
  }

  async function panelWith(updates: UpdateChecker | null, container = false) {
    const { server, listen } = createPanel({
      openAccess: true,
      configPath: join(dir, "updates.json"),
      sources: { cli: versionedCli(), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
      port: 0,
      updates,
      container,
    });
    const address = await listen();
    return {
      url: `http://127.0.0.1:${address.port}`,
      stop: () => new Promise<void>((done) => server.close(() => done())),
    };
  }

  it("reports the newer registry version per module and passes package, version and install through", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ "dist-tags": { latest: "0.2.0" } })));
    const panel = await panelWith(new UpdateChecker({ fetch: fetcher as never }), true);
    try {
      const answer = (await (await fetch(`${panel.url}/api/updates`)).json()) as {
        enabled: boolean;
        container: boolean;
        updates: Record<string, { latest: string; updateAvailable: boolean }>;
      };
      expect(answer.enabled).toBe(true);
      expect(answer.container).toBe(true);
      expect(answer.updates["alpha"]).toEqual({ latest: "0.2.0", updateAvailable: true });
      expect(answer.updates["beta"]).toEqual({ latest: "0.2.0", updateAvailable: false });

      const { modules } = (await (await fetch(`${panel.url}/api/modules`)).json()) as {
        modules: { id: string; package?: string; version?: string; install?: string }[];
      };
      expect(modules.find((m) => m.id === "alpha")).toMatchObject({
        package: "@pontix/adapter-alpha",
        version: "0.1.0",
        install: "npm",
      });
    } finally {
      await panel.stop();
    }
  });

  it("makes no registry request at all when the check is off", async () => {
    const panel = await panelWith(null);
    try {
      const answer = (await (await fetch(`${panel.url}/api/updates`)).json()) as { enabled: boolean; updates: object };
      expect(answer).toMatchObject({ enabled: false, updates: {} });
    } finally {
      await panel.stop();
    }
  });

  it("still answers when the registry cannot be reached", async () => {
    const offline = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const panel = await panelWith(new UpdateChecker({ fetch: offline as never }));
    try {
      const answer = (await (await fetch(`${panel.url}/api/updates`)).json()) as {
        updates: Record<string, { latest: string | null; updateAvailable: boolean }>;
      };
      expect(answer.updates["alpha"]).toEqual({ latest: null, updateAvailable: false });
    } finally {
      await panel.stop();
    }
  });

  it("is behind the session gate like the other reads", async () => {
    // The default panel of this file has a front door and the default checker,
    // which is never reached: the gate answers first.
    expect((await fetch(`${base}/api/updates`)).status).toBe(401);
  });
});

describe("GET /api/connect", () => {
  async function connectWith(mcp: { url?: string; tokenFile?: string } | undefined, signedIn = true): Promise<Response> {
    const { server, listen } = createPanel({
      passphrase: PASSPHRASE,
      configPath: join(dir, "connect.json"),
      sources: { cli: fakeCli(dir), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
      port: 0,
      ...(mcp === undefined ? {} : { mcp }),
    });
    const address = await listen();
    const origin = `http://127.0.0.1:${address.port}`;
    try {
      let cookie = "";
      if (signedIn) {
        const login = await fetch(`${origin}/api/login`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ passphrase: PASSPHRASE }),
        });
        cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] as string;
      }
      return await fetch(`${origin}/api/connect`, { headers: cookie === "" ? {} : { cookie } });
    } finally {
      await new Promise((done) => server.close(() => done(undefined)));
    }
  }

  function tokenFile(contents: string): string {
    const path = join(dir, "http-token");
    writeFileSync(path, contents);
    return path;
  }

  it("refuses without a session", async () => {
    const response = await connectWith({ url: "http://localhost:7800/mcp", tokenFile: tokenFile("secret-token-value\n") }, false);

    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("secret-token-value");
  });

  it("gives the address and the token from the file, uncached", async () => {
    const response = await connectWith({ url: "http://localhost:9900/mcp", tokenFile: tokenFile("secret-token-value\n") });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ available: true, url: "http://localhost:9900/mcp", token: "secret-token-value" });
  });

  it("defaults the address when only the token file is known", async () => {
    const body = (await (await connectWith({ tokenFile: tokenFile("secret-token-value") })).json()) as { url?: string };

    expect(body.url).toBe("http://localhost:7800/mcp");
  });

  it("says the token is unavailable, and sends none, when the file is missing or empty", async () => {
    for (const path of [join(dir, "absent"), tokenFile("  \n")]) {
      const body = await (await connectWith({ url: "http://localhost:7800/mcp", tokenFile: path })).json();

      expect(body).toEqual({ available: false, reason: "token_unavailable", url: "http://localhost:7800/mcp" });
    }
  });

  it("says it is not configured when the panel runs on its own", async () => {
    expect(await (await connectWith(undefined)).json()).toEqual({ available: false, reason: "not_configured" });
  });

  it("puts the token in no other answer", async () => {
    const mcp = { url: "http://localhost:7800/mcp", tokenFile: tokenFile("secret-token-value") };
    const { server, listen } = createPanel({
      openAccess: true,
      configPath: join(dir, "other.json"),
      sources: { cli: fakeCli(dir), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
      port: 0,
      mcp,
    });
    const address = await listen();
    try {
      for (const path of ["/", "/api/modules", "/api/session", "/api/activity"]) {
        expect(await (await fetch(`http://127.0.0.1:${address.port}${path}`)).text(), path).not.toContain("secret-token-value");
      }
    } finally {
      await new Promise((done) => server.close(() => done(undefined)));
    }
  });
});
