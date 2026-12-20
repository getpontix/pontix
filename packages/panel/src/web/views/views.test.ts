import { describe, expect, it } from "vitest";
import type { CatalogItem, PanelModule } from "../contract.js";
import { LOCALES, type Locale } from "../i18n.js";
import { emptyState, type AppState } from "../state.js";
import { activityView } from "./activity.js";
import { CATALOG_RESULTS_ID, catalogResults, catalogView, tileDescription } from "./catalog.js";
import { connectSelector } from "../selectors.js";
import { modulesView } from "./modules.js";
import { navMarkup } from "./nav.js";

/**
 * The panes, rendered from a state a test made up.
 *
 * These assertions used to run against the live server through a hand-written
 * DOM shim that evaluated the page's inline script — five stubbed globals, a
 * cache of fake elements and a 400ms sleep per test. They are the same claims;
 * what changed is that a view is now a function of its argument, so there is
 * nothing to stub and nothing to wait for.
 */
/** A connector with one account, the primary one, holding the module's own credentials. */
function single(module: Omit<PanelModule, "accounts">): PanelModule {
  return { ...module, accounts: [{ name: "default", primary: true, credentials: module.credentials }] };
}

const MERCADONA: PanelModule = single({
  id: "mercadona",
  displayName: "Mercadona",
  homepage: "https://tienda.mercadona.es",
  sourceKind: "private_api",
  category: "supermarket",
  // No verifiedAt: this one's field names are still guesses.
  enabled: true,
  configured: false,
  credentials: [
    { name: "email", env: "PONTIX_MERCADONA_EMAIL", required: true, secret: false, set: true },
    { name: "password", env: "PONTIX_MERCADONA_PASSWORD", required: true, secret: true, set: false },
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
});

const PLAYTOMIC: PanelModule = single({
  id: "playtomic",
  displayName: "Playtomic",
  homepage: "https://playtomic.io",
  sourceKind: "private_api",
  category: "sport",
  verifiedAt: "2026-09-08",
  enabled: false,
  configured: true,
  credentials: [
    { name: "email", env: "PONTIX_PLAYTOMIC_EMAIL", required: true, secret: false, set: true },
  ],
  tools: [{ name: "playtomic_find_matches", readOnly: true, description: "Find matches." }],
});

// Named for nothing real on purpose: what is asserted below is that the panel
// words the button from the module's own name and never from a provider's.
const NOTEBOOK: PanelModule = single({
  id: "notebook",
  displayName: "Notebook",
  homepage: "https://notebook.example",
  sourceKind: "official_api",
  category: "productivity",
  enabled: true,
  configured: false,
  oauth: {
    authorizationUrl: "https://accounts.example.com/authorize",
    tokenUrl: "https://accounts.example.com/token",
    scopes: ["read"],
    clientIdField: "client_id",
    refreshTokenField: "refresh_token",
  },
  credentials: [
    { name: "client_id", env: "PONTIX_NOTEBOOK_CLIENT_ID", required: true, secret: false, set: false },
    { name: "refresh_token", env: "PONTIX_NOTEBOOK_REFRESH_TOKEN", required: true, secret: true, set: false },
  ],
  tools: [{ name: "notebook_list", readOnly: true, description: "List notes." }],
});

const CATALOG: readonly CatalogItem[] = [
  { id: "lupa", name: "Lupa", category: "supermarket", status: "planned", installed: false, brand: { tint: "#0b3b8c", mark: "l" } },
  { id: "masmovil", name: "MasMovil", category: "telco", status: "installable", package: "@pontix/adapter-masmovil", installed: false },
];

function state(over: Partial<AppState> = {}): AppState {
  return { ...emptyState("en"), modules: [MERCADONA, PLAYTOMIC], catalog: CATALOG, ...over };
}

describe("the modules pane", () => {
  it("shows nothing until something is added", () => {
    const html = modulesView(state({ modules: [{ ...MERCADONA, enabled: false }] }));

    // Installed but not enabled is not "running": Modules says where to add one
    // rather than listing what is not there.
    expect(html).toContain("Nothing added yet");
    expect(html).not.toContain("PONTIX_MERCADONA_EMAIL");
  });

  it("says what each tool does, in the adapter's own words", () => {
    const html = modulesView(state());

    expect(html).toContain("mercadona_get_customer");

    // Shortened in the cell, whole on hover — the adapter wrote one sentence
    // for a model and the panel is not the place to write a second. Asserted on
    // the cell rather than on the page, because the long form is *supposed* to
    // be on the page: it is the title attribute.
    const cells = [...html.matchAll(/<div class="what" title="([^"]*)">([^<]*)<\/div>/g)];
    const first = cells[0];

    expect(first).toBeDefined();
    expect(first?.[2]).toBe("Get the signed-in account holder: name and email.");
    expect(first?.[1]).toContain("which is why it is a whole paragraph");
  });

  it("says it in the reader's language when the adapter wrote it that way", () => {
    expect(modulesView(state({ locale: "es" }))).toContain("Obtiene el titular de la cuenta");
  });

  it("falls back to the model's wording rather than leaving a blank", () => {
    // mercadona_list_recipients has no Spanish. An English sentence beats an
    // empty cell, and the panel has no business inventing a translation.
    expect(modulesView(state({ locale: "es" }))).toContain("List who past orders were delivered to.");
  });

  it("warns about the connector nobody has confirmed, and dates the one that is", () => {
    const html = modulesView(state({ modules: [MERCADONA, { ...PLAYTOMIC, enabled: true }] }));

    expect(html).toContain("field names unconfirmed");
    expect(html).toContain("field names confirmed 2026-09-08");
    // Never a terminal command: a person clears this from the panel.
    expect(html).not.toContain("pontix capture");
  });

  describe("field names of a connector nobody has published a check for", () => {
    const connected = (over: Partial<PanelModule> = {}): PanelModule =>
      single({
        ...MERCADONA,
        credentials: MERCADONA.credentials.map((field) => ({ ...field, set: true })),
        ...over,
      });

    it("promises a confirmation, mildly, while no account is connected", () => {
      const html = modulesView(state({ modules: [MERCADONA] }));

      expect(html).toContain('<p class="sub">Field names are confirmed when you connect an account</p>');
      expect(html).not.toContain("a first call may answer");
      expect(html).not.toContain("pontix capture");
    });

    it("asks for the check once an account is connected, in the panel's own words", () => {
      const html = modulesView(state({ modules: [connected()] }));

      expect(html).toContain("a first call may answer that the service changed shape");
      expect(html).toContain("Use Test the connection to confirm them with your account.");
      expect(html).toContain("field names unconfirmed");
      expect(html).not.toContain("pontix capture");
    });

    it("drops the warning and dates the confirmation when this account confirmed them", () => {
      const html = modulesView(
        state({ modules: [connected({ confirmation: { at: "2026-11-26", account: "default", ok: true } })] }),
      );

      expect(html).toContain("Field names confirmed with your account on 2026-11-26");
      expect(html).not.toContain("field names unconfirmed");
      expect(html).not.toContain("a first call may answer");
    });

    it("names what failed and says the connector may need an update", () => {
      const html = modulesView(
        state({
          modules: [
            connected({
              confirmation: {
                at: "2026-11-26",
                account: "default",
                ok: false,
                failed: [{ tool: "mercadona_list_recipients", problem: "no field matched" }],
              },
            }),
          ],
        }),
      );

      expect(html).toContain("field names unconfirmed");
      expect(html).toContain("mercadona_list_recipients (no field matched)");
      expect(html).toContain("may need an update");
      expect(html).not.toContain("pontix capture");
    });

    it("says it is confirming while a run is in flight, in place of an older answer", () => {
      const html = modulesView(
        state({
          modules: [
            connected({ confirming: true, confirmation: { at: "2026-11-26", account: "default", ok: false } }),
          ],
        }),
      );

      expect(html).toContain("Confirming field names…");
      expect(html).not.toContain("did not confirm");
      expect(html).not.toContain("a first call may answer");
      expect(modulesView(state({ locale: "es", modules: [connected({ confirming: true })] }))).toContain(
        "Confirmando los nombres de campo…",
      );
    });

    it("says it in Spanish too, without a terminal command", () => {
      const html = modulesView(state({ locale: "es", modules: [MERCADONA, connected({ id: "otro" })] }));

      expect(html).toContain("Los nombres de campo se confirman al conectar una cuenta");
      expect(html).toContain("Usa Probar la conexión para confirmarlos con tu cuenta.");
      expect(html).not.toContain("pontix capture");
    });
  });

  it("does not warn about field names where the source publishes a schema", () => {
    const official = single({ ...MERCADONA, id: "telegram", sourceKind: "official_api" });
    const exported = single({ ...MERCADONA, id: "takeout", sourceKind: "authorized_export" });
    const html = modulesView(state({ modules: [official, exported] }));

    expect(html).not.toContain("field names unconfirmed");
    expect(html).not.toContain("No live account has confirmed");
    expect(html).not.toContain("field names confirmed");
  });

  it("still warns about a browser-driven connector nobody has confirmed", () => {
    const html = modulesView(state({ modules: [single({ ...MERCADONA, sourceKind: "browser_automation" })] }));

    expect(html).toContain("field names unconfirmed");
  });

  it("names the tool a third-party warning is about, not the table it sits under", () => {
    // The note goes below the whole table, so with no name it reads as a
    // property of every row in it — one true warning about
    // mercadona_list_recipients and one false one about a tool that returns
    // nobody but the account holder.
    const html = modulesView(state());
    const notes = [...html.matchAll(/<p class="note">([\s\S]*?)<\/p>/g)].map((m) => m[1] ?? "");
    const about = notes.find((note) => note.includes("mercadona_list_recipients"));

    expect(html).toContain("other people&#39;s data: names, addresses");
    expect(about).toBeDefined();
    expect(about).toContain("off until you allow it here");
    expect(about).toContain("--allow-third-party-data");
    expect(about).not.toContain("mercadona_get_customer");
  });

  it("offers Allow on a third-party tool, Revoke once allowed, and Allow again when stale", () => {
    const withConsent = (consent?: "allowed" | "stale" | "none"): PanelModule => ({
      ...MERCADONA,
      tools: MERCADONA.tools.map((tool) =>
        tool.thirdPartyData === undefined
          ? tool
          : { ...tool, consentKey: "list_recipients", ...(consent === undefined ? {} : { consent }) },
      ),
    });

    const none = modulesView(state({ modules: [withConsent("none")] }));
    expect(none).toContain('data-consent="mercadona" data-tool="list_recipients" data-allow="1">Allow other people&#39;s data<');
    expect(none).toContain("Off: it returns other people&#39;s data and you have not allowed it yet");
    expect(none).not.toContain("needs your permission again");

    const allowed = modulesView(state({ modules: [withConsent("allowed")] }));
    expect(allowed).toContain('data-tool="list_recipients" data-allow="0">Remove permission for other people&#39;s data<');
    expect(allowed).toContain("Allowed to return other people&#39;s data");

    const stale = modulesView(state({ modules: [withConsent("stale")] }));
    expect(stale).toContain("needs your permission again");
    expect(stale).toContain('data-allow="1">Allow other people&#39;s data<');

    // A tool that returns nobody else's data has no control at all.
    expect(none.match(/data-consent=/g)).toHaveLength(1);
  });

  it("words the consent control in Spanish", () => {
    const html = modulesView(
      state({
        locale: "es",
        modules: [
          { ...MERCADONA, tools: MERCADONA.tools.map((tool) => (tool.consentKey === undefined && tool.thirdPartyData ? { ...tool, consentKey: "x", consent: "stale" as const } : tool)) },
        ],
      }),
    );
    expect(html).toContain("necesita tu permiso otra vez");
    expect(html).toContain(">Permitir datos de otras personas<");
  });

  it("shows a persistent notice, in both languages, when the config cannot be read", () => {
    const en = modulesView(state({ configUnreadable: "panel.json" }));
    const es = modulesView(state({ configUnreadable: "panel.json", locale: "es" }));
    const empty = modulesView(state({ modules: [], configUnreadable: "panel.json" }));

    expect(en).toContain("panel.json can&#39;t be read, so changes are not saved.");
    expect(es).toContain("No se puede leer panel.json");
    expect(empty).toContain('class="note"');
  });

  it("shows each enabled connector that is not installed as its own note, in both languages", () => {
    const pendingInstalls = [
      { id: "telegram", state: "failed" as const, code: "integrity_mismatch", message: "x", attempts: 1 },
      { id: "wallapop", state: "waiting" as const, code: "network", message: "x", attempts: 2 },
      { id: "renfe", state: "needs_install" as const, code: "module_updates_off", message: "x", attempts: 0 },
      { id: "fuel", state: "needs_install" as const, code: "registry_off", message: "x", attempts: 0 },
      { id: "", state: "unchecked" as const, code: "inspect", message: "x", attempts: 1 },
      { id: "duin", state: "installing" as const, message: "x", attempts: 1 },
    ];
    const en = modulesView(state({ pendingInstalls }));
    const es = modulesView(state({ pendingInstalls, locale: "es" }));
    const empty = modulesView(state({ modules: [], pendingInstalls }));

    expect(en).toContain("telegram is enabled but could not be installed: The downloaded package does not match");
    expect(en).toContain("tries again the next time it starts");
    expect(en).toContain("wallapop is enabled but could not be installed: Could not reach the registry");
    expect(en).toContain("will try again on its own");
    expect(en).toContain("renfe is enabled but not installed, and installing in place is off");
    expect(en).toContain("duin is enabled but not installed yet");
    expect(en).toContain("fuel is enabled but not installed, and registry requests are off");
    expect(en).toContain("could not check which enabled connectors are installed");
    expect(es).toContain("no pudo comprobar qué conectores");
    const gaveUp = modulesView(state({ pendingInstalls: [{ id: "", state: "unchecked", code: "inspect", message: "x", attempts: 6, retrying: false }] }));
    const gaveUpEs = modulesView(state({ pendingInstalls: [{ id: "", state: "unchecked", code: "inspect", message: "x", attempts: 6, retrying: false }], locale: "es" }));
    expect(gaveUp).toContain("has stopped trying. Restart the container");
    expect(gaveUp).not.toContain("on its own");
    expect(gaveUpEs).toContain("Reinicia el contenedor");
    expect(es).toContain("telegram está activado pero no se pudo instalar");
    expect(es).toContain("renfe está activado pero no instalado");
    expect(empty).toContain("telegram is enabled but could not be installed");
    expect(modulesView(state())).not.toContain("is enabled but");
  });

  it("says, in both languages, that the server runs with --allow-third-party-data", () => {
    const activity = { reported: true, running: true, events: [], drift: [], allowThirdPartyData: true };
    const en = modulesView(state({ activity }));
    const es = modulesView(state({ activity, locale: "es" }));
    const empty = modulesView(state({ modules: [], activity }));

    expect(en).toContain(
      "The server runs with --allow-third-party-data: every tool may send other people&#39;s data, whatever is chosen below.",
    );
    expect(es).toContain("El servidor se ejecuta con --allow-third-party-data");
    expect(empty).toContain("--allow-third-party-data");
  });

  it("shows nothing about it when the flag is off or the server does not report it", () => {
    const base = { reported: true, running: true, events: [], drift: [] };

    expect(modulesView(state())).not.toContain("The server runs with --allow-third-party-data");
    expect(modulesView(state({ activity: { ...base, allowThirdPartyData: false } }))).not.toContain("The server runs with --allow-third-party-data");
    expect(modulesView(state({ activity: base }))).not.toContain("The server runs with --allow-third-party-data");
  });

  it("shows no such notice when the config reads fine", () => {
    expect(modulesView(state())).not.toContain("changes are not saved");
  });

  it("offers no boxes at all when credentials cannot be stored", () => {
    const html = modulesView(state({ canStore: false }));

    // A form that goes nowhere is how somebody believes a password is saved
    // when it is not.
    expect(html).not.toContain('class="cred"');
    expect(html).toContain("Credentials come from");
  });

  it("offers an empty box with something to do, not dots that look like a value", () => {
    const html = modulesView(state({ canStore: true, locale: "es" }));

    // Dots read as a loaded password box, and the first thing anybody does with
    // one of those is press Save — which sends nothing, because an untouched
    // box is skipped on purpose.
    expect(html).not.toContain("•");
    // email is set, password is not: both hints appear, and each says what
    // typing in that box would do.
    expect(html).toContain('placeholder="escribe para reemplazar"');
    expect(html).toContain('placeholder="escribe para guardar"');
  });
});

describe("signing in through the browser", () => {
  it("offers the button on a module that declares oauth, and on no other", () => {
    const html = modulesView(state({ canStore: true, modules: [NOTEBOOK, MERCADONA] }));

    expect(html).toContain('data-signin="notebook"');
    // The declaration is the only thing the panel decides from.
    expect(html).not.toContain('data-signin="mercadona"');
  });

  it("branches on the redirect: a custom scheme logs in through the CLI, an HTTP one stays in the browser", () => {
    const custom: PanelModule = {
      ...NOTEBOOK,
      oauth: { ...(NOTEBOOK.oauth as NonNullable<PanelModule["oauth"]>), redirectUri: "com.example.app://callback" },
    };
    const html = modulesView(state({ canStore: true, modules: [custom] }));

    expect(html).toContain('data-login="notebook"');
    expect(html).not.toContain('data-signin="notebook"');
    expect(html).toContain('data-signin-note="notebook"');
    expect(html).toContain("or paste a refresh token below");
    // Unchanged for the HTTP callback flow.
    const http = modulesView(state({ canStore: true, modules: [NOTEBOOK] }));
    expect(http).toContain('data-signin="notebook"');
    expect(http).not.toContain("data-login");
    expect(http).not.toContain("paste a refresh token");
  });

  it("offers it with no client id stored yet, because the click explains what is missing", () => {
    // NOTEBOOK's client id is unset. A button that vanished here would teach
    // nothing; the start route answers `client_id_missing` and the page says so.
    expect(modulesView(state({ canStore: true, modules: [NOTEBOOK] }))).toContain('data-signin="notebook"');
  });

  it("offers nothing when credentials cannot be stored", () => {
    // Nowhere to put the refresh token, so starting would only fail at the end.
    const html = modulesView(state({ canStore: false, modules: [NOTEBOOK] }));

    expect(html).not.toContain("data-signin");
  });

  it("words the button from the module's own name, in either language", () => {
    const en = modulesView(state({ canStore: true, modules: [NOTEBOOK], locale: "en" }));
    const es = modulesView(state({ canStore: true, modules: [NOTEBOOK], locale: "es" }));

    expect(en).toContain("Sign in with Notebook");
    expect(es).toContain("Iniciar sesión con Notebook");
    // The route is reusable, so the copy cannot belong to one provider.
    expect(`${en}${es}`).not.toMatch(/google/i);
  });

  it("gives the outcome somewhere to be written, beside the other buttons", () => {
    const html = modulesView(state({ canStore: true, modules: [NOTEBOOK] }));

    expect(html).toContain('data-signin-note="notebook"');
    expect(html.indexOf('data-save="notebook"')).toBeLessThan(html.indexOf('data-signin="notebook"'));
  });

  it("escapes what it interpolates", () => {
    const hostile = { ...NOTEBOOK, id: "notebook", displayName: '<img src=x onerror="alert(1)">' };
    const html = modulesView(state({ canStore: true, modules: [hostile] }));

    expect(html).not.toContain("<img");
  });
});

describe("accounts of one connector", () => {
  const field = (name: string, set: boolean, storedHere = false) => ({
    name,
    env: `PONTIX_MERCADONA_${name.toUpperCase()}`,
    required: true,
    secret: name === "password",
    set,
    ...(storedHere ? { storedHere: true } : {}),
  });
  const TWO: PanelModule = {
    ...MERCADONA,
    accounts: [
      { name: "personal", primary: true, credentials: MERCADONA.credentials },
      { name: "maria", primary: false, credentials: [field("email", true, true), field("password", false)] },
    ],
  };

  it("shows each account with its name, the primary marked", () => {
    const html = modulesView(state({ canStore: true, modules: [TWO] }));

    expect(html.match(/data-account-section="/g)).toHaveLength(2);
    expect(html).toContain('data-account-section="personal"');
    expect(html).toContain('data-account-section="maria"');
    expect(html.match(/class="badge">primary</g)).toHaveLength(1);
    expect(html.indexOf('data-account-section="personal"')).toBeLessThan(html.indexOf('data-account-section="maria"'));
  });

  it("scopes every box and button to its account through data-account", () => {
    const html = modulesView(state({ canStore: true, modules: [TWO] }));
    const maria = html.slice(html.indexOf('data-account-section="maria"'), html.indexOf('class="caption">Tools'));

    for (const attribute of ["data-save", "data-check", "data-verdict", "data-remove"]) {
      expect(maria, attribute).toMatch(new RegExp(`${attribute}="mercadona" data-account="maria"`));
    }
    expect(maria.match(/class="cred" data-module="mercadona" data-account="maria"/g)).toHaveLength(2);
    // Another account's boxes never carry this account's name.
    expect(html.match(/data-account="personal"/g)?.length).toBeGreaterThan(0);
  });

  it("offers Rename on the primary, Remove on the others, and never Remove on the primary", () => {
    const html = modulesView(state({ canStore: true, modules: [TWO] }));

    expect(html).toContain('data-rename="mercadona" data-account="personal"');
    expect(html).toContain('data-remove="mercadona" data-account="maria"');
    expect(html).not.toContain('data-remove="mercadona" data-account="personal"');
    expect(html).not.toContain('data-rename="mercadona" data-account="maria"');
  });

  it("renders the rename editor only for the module being renamed, on its primary", () => {
    const html = modulesView(state({ canStore: true, modules: [TWO, PLAYTOMIC], renaming: "mercadona" }));

    expect(html).toContain('data-rename-input="mercadona" value="personal"');
    expect(html).toContain('data-rename-save="mercadona"');
    expect(html).toContain('data-rename-cancel="mercadona"');
    expect(html.match(/data-rename-input=/g)).toHaveLength(1);
    expect(html).not.toContain('data-rename="mercadona" data-account="personal"');
    expect(html).toContain('data-remove="mercadona" data-account="maria"');
  });

  it("keeps the plain Rename button when nothing is being renamed", () => {
    const html = modulesView(state({ canStore: true, modules: [TWO] }));

    expect(html).toContain('data-rename="mercadona" data-account="personal"');
    expect(html).not.toContain("data-rename-input");
  });

  it("escapes the name in the rename editor", () => {
    const evil: PanelModule = {
      ...TWO,
      accounts: TWO.accounts.map((a) => (a.primary ? { ...a, name: '"><script>x</script>' } : a)),
    };
    const html = modulesView(state({ canStore: true, modules: [evil], renaming: "mercadona" }));

    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("draws no rename editor where credentials cannot be stored", () => {
    expect(modulesView(state({ canStore: false, modules: [TWO], renaming: "mercadona" }))).not.toContain("data-rename");
  });

  it("scopes the sign-in button and its note to the account", () => {
    const two: PanelModule = {
      ...NOTEBOOK,
      accounts: [
        { name: "default", primary: true, credentials: NOTEBOOK.credentials },
        { name: "work", primary: false, credentials: NOTEBOOK.credentials },
      ],
    };
    const html = modulesView(state({ canStore: true, modules: [two] }));

    expect(html).toContain('data-signin="notebook" data-account="work"');
    expect(html).toContain('data-signin-note="notebook" data-account="work"');
  });

  it("keeps the single-account display to one primary section with the same rows", () => {
    const html = modulesView(state({ canStore: true }));

    expect(html.match(/data-account-section="/g)).toHaveLength(1);
    expect(html).toContain('data-account-section="default"');
    expect(html).toContain("<td>Email</td>");
    expect(html).not.toContain("data-remove");
  });

  it("offers a name box and an Add account button, in either language, only where credentials can be stored", () => {
    const en = modulesView(state({ canStore: true }));
    const es = modulesView(state({ canStore: true, locale: "es" }));

    expect(en).toContain('data-new-account="mercadona"');
    expect(en).toContain('data-add-account="mercadona"');
    expect(en).toContain("Add account");
    expect(es).toContain("Añadir cuenta");
    expect(modulesView(state({ canStore: false }))).not.toContain("data-add-account");
    expect(modulesView(state({ canStore: false, modules: [TWO] }))).not.toContain("data-rename");
  });

  it("draws an account that was named but has nothing stored as an empty form", () => {
    const html = modulesView(state({ canStore: true, drafts: { mercadona: ["work"] } }));

    expect(html).toContain('data-account-section="work"');
    expect(html).toContain("The account exists once you save a credential");
    expect(html).toContain('data-save="mercadona" data-account="work"');
    // Its rows are empty: nothing of the primary's state leaks into it.
    const work = html.slice(html.indexOf('data-account-section="work"'));
    expect(work).not.toContain('class="set"');
  });

  it("does not draw a draft twice once the account exists", () => {
    const html = modulesView(state({ canStore: true, modules: [TWO], drafts: { mercadona: ["maria"] } }));

    expect(html.match(/data-account-section="maria"/g)).toHaveLength(1);
  });

  it("never pre-fills a box and escapes an account name", () => {
    const hostile: PanelModule = {
      ...TWO,
      accounts: [...TWO.accounts, { name: '"><img src=x>', primary: false, credentials: [] }],
    };
    const html = modulesView(state({ canStore: true, modules: [hostile] }));

    expect(html).not.toContain("<img");
    expect(html).not.toMatch(/<input[^>]*value=/);
  });
});

describe("the catalogue as the place connectors are added", () => {
  it("lists every connector, installed or not, with its declared category", () => {
    const html = catalogView(state());

    for (const id of ["mercadona", "playtomic", "lupa", "masmovil"]) {
      expect(html, id).toContain(id);
    }
    // The category comes from the adapter's own manifest via pontix inspect,
    // not from a table in the panel.
    expect(html).toMatch(/data-cat-filter="supermarket"[^>]*>supermarket<span class="n">2<\/span>/);
    expect(html).toMatch(/data-cat-filter="sport"[^>]*>sport<span class="n">1<\/span>/);
  });

  it("offers an action for what is installed and none for what is not built", () => {
    const html = catalogView(state());

    // An Add button for a connector with no package would be a lie, so the
    // unbuilt ones carry their state instead.
    expect(html).toMatch(/data-id="playtomic"[\s\S]*?<button class="act add"/);
    expect(html).toMatch(/data-id="mercadona"[\s\S]*?<button class="act remove"/);
    expect(html).toMatch(/data-id="lupa"[\s\S]*?<span class="pill"/);
    expect(html).not.toMatch(/data-id="lupa"[\s\S]*?<button/);
  });

  it("names a category it has never heard of rather than leaving a blank", () => {
    // A newer pontix than this panel. Rendering the slug is honest; rendering
    // nothing loses the row's only label.
    const html = catalogView(state({ modules: [{ ...MERCADONA, category: "veterinary" }] }));

    expect(html).toContain("veterinary");
  });

  it("shows a connector once, as installed, when the registry also lists it", () => {
    const both = [...CATALOG, { id: "mercadona", name: "Mercadona", category: "supermarket", status: "planned", installed: false } as CatalogItem];
    const html = catalogView(state({ catalog: both }));

    expect(html.match(/data-id="mercadona"/g)).toHaveLength(1);
    expect(html).toMatch(/data-id="mercadona"[\s\S]*?<button/);
  });
});

describe("connector names in the panel's language", () => {
  const head = (html: string): string => html.match(/<div class="head">[\s\S]*?<span class="state">/)?.[0] ?? "";
  const withId = { ...MERCADONA, id: "fuel", displayName: "Gasolineras", sourceKind: "official_api" as const };

  it("shows the display name in a row and not the bare id", () => {
    const html = head(modulesView(state({ locale: "es", modules: [withId] })));

    expect(html).toContain('<span class="id">Gasolineras</span>');
    expect(html).not.toContain(">fuel<");
    expect(modulesView(state({ modules: [withId] }))).toContain('data-id="fuel"');
  });

  it("says the source kind in each locale", () => {
    expect(head(modulesView(state({ locale: "es", modules: [withId] })))).toContain("API oficial");
    expect(head(modulesView(state({ locale: "en", modules: [withId] })))).toContain("Official API");
    expect(head(modulesView(state({ locale: "es", modules: [withId] })))).not.toContain("official_api");
  });

  it("shows only the name on a catalogue tile, yet still finds it by id", () => {
    const entry: CatalogItem = { id: "fuel", name: "Gasolineras", category: "utility", status: "installable", package: "@pontix/adapter-fuel", installed: false };
    const view = (q: string): string => catalogView(state({ modules: [], catalog: [entry], catalogQuery: q }));

    expect(view("")).toContain('<span class="ctile-names"><span class="id">Gasolineras</span></span>');
    expect(view("fuel")).toContain('data-id="fuel"');
    expect(view("zzz")).not.toContain('data-id="fuel"');
  });

  it("finds a tile whatever the accents and case of the search", () => {
    // The shared matcher folds accents, so the connector catalogue does too, not only the MCP one.
    const entry: CatalogItem = { id: "masmovil", name: "Línea Móvil", category: "telecom", status: "installable", package: "@pontix/adapter-masmovil", installed: false };
    const view = (q: string): string => catalogView(state({ modules: [], catalog: [entry], catalogQuery: q }));

    expect(view("linea movil")).toContain('data-id="masmovil"');
    expect(view("LÍNEA")).toContain('data-id="masmovil"');
    expect(view("lineas")).not.toContain('data-id="masmovil"');
  });
});

describe("the catalogue as tiles to search and narrow", () => {
  const withDescriptions = (over: Partial<AppState> = {}): string =>
    catalogView(
      state({
        catalog: [
          ...CATALOG,
          { id: "mercadona", name: "Mercadona", category: "supermarket", status: "installable", installed: true, description: "Weekly shop and orders." },
        ],
        ...over,
      }),
    );
  const ids = (html: string): string[] => [...html.matchAll(/<article class="ctile" data-id="([^"]+)"/g)].map((m) => m[1] ?? "");
  const groups = (html: string): string[] => [...html.matchAll(/data-group="([a-z]+)"/g)].map((m) => m[1] ?? "");

  it("groups as Added, Available, Planned, in that order, with counts", () => {
    const html = catalogView(state());

    expect(groups(html)).toEqual(["added", "available", "planned"]);
    expect(html).toMatch(/Added<span class="n">1<\/span>/);
    expect(html).toMatch(/Available<span class="n">2<\/span>/);
    expect(html).toMatch(/Planned<span class="n">1<\/span>/);
    expect(ids(html)).toEqual(["mercadona", "playtomic", "masmovil", "lupa"]);
  });

  it("marks only added connectors as active and leaves out empty groups", () => {
    const html = catalogView(state({ modules: [PLAYTOMIC], catalog: [] }));

    expect(groups(html)).toEqual(["available"]);
    expect(html).not.toContain(">active<");
    expect(catalogView(state())).toContain('<span class="pill live">active</span>');
  });

  it("gives a planned connector no action at all", () => {
    const html = catalogView(state({ modules: [], catalog: [CATALOG[0] as CatalogItem] }));

    expect(html).toContain('data-group="planned"');
    expect(html).not.toContain("<button class=");
    expect(html).not.toContain("data-install-run");
  });

  it("counts chips by the search, with All as the total", () => {
    const html = withDescriptions({ catalogQuery: "mer" });

    expect(html).toMatch(/data-cat-filter=""[^>]*>All<span class="n">1<\/span>/);
    expect(html).toMatch(/data-cat-filter="supermarket"[^>]*>supermarket<span class="n">1<\/span>/);
    // A chip stays when its count drops to zero, so the row does not jump while typing.
    expect(html).toMatch(/data-cat-filter="sport"[^>]*>sport<span class="n">0<\/span>/);
  });

  it("narrows to a category and says which chip is pressed", () => {
    const html = catalogView(state({ catalogCategory: "supermarket" }));

    expect(ids(html)).toEqual(["mercadona", "lupa"]);
    expect(html).toMatch(/data-cat-filter="supermarket" aria-pressed="true"/);
    expect(html).toMatch(/data-cat-filter="" aria-pressed="false"/);
    expect(catalogView(state())).toMatch(/data-cat-filter="" aria-pressed="true"/);
  });

  it("searches id, name, category label and description, ignoring case", () => {
    expect(ids(withDescriptions({ catalogQuery: "LUPA" }))).toEqual(["lupa"]);
    expect(ids(withDescriptions({ catalogQuery: "playtom" }))).toEqual(["playtomic"]);
    expect(ids(withDescriptions({ catalogQuery: "telco" }))).toEqual(["masmovil"]);
    expect(ids(withDescriptions({ catalogQuery: "weekly shop" }))).toEqual(["mercadona"]);
  });

  it("shows the search text back in the box, escaped", () => {
    expect(catalogView(state({ catalogQuery: '"><b>' }))).not.toContain("<b>");
    expect(catalogView(state({ catalogQuery: "lupa" }))).toContain('value="lupa"');
  });

  it("has a labelled search input", () => {
    const html = catalogView(state());

    expect(html).toContain('<label for="catalog-search">Search connectors</label>');
    expect(html).toContain('<input id="catalog-search" type="search"');
  });

  it("shows an empty state, and no group, when nothing matches", () => {
    const html = catalogView(state({ catalogQuery: "zzz" }));

    expect(html).toContain("data-empty");
    expect(html).toContain("No connector matches.");
    expect(ids(html)).toEqual([]);
  });

  it("describes an installed connector from the registry, and an entry from its own text", () => {
    const html = withDescriptions();

    expect(html).toMatch(/data-id="mercadona"[\s\S]*?Weekly shop and orders\./);
    // No description anywhere: the tile has no empty paragraph.
    expect(html).not.toContain('<p class="ctile-desc"></p>');
  });

  it("prefers an installed module's own description over the registry's, and has none without either", () => {
    const registry = { id: "mercadona", name: "Mercadona", category: "supermarket", status: "installable", installed: true, description: "From npm." } as CatalogItem;
    const own = catalogView(state({ modules: [{ ...MERCADONA, description: "From the package." }], catalog: [registry] }));
    const fallback = catalogView(state({ modules: [MERCADONA], catalog: [registry] }));
    const none = catalogView(state({ modules: [MERCADONA], catalog: [] }));

    expect(own).toContain("From the package.");
    expect(own).not.toContain("From npm.");
    expect(fallback).toContain("From npm.");
    expect(none).not.toContain("ctile-desc");
  });

  describe("localized descriptions", () => {
    const registry = (over: Partial<CatalogItem> = {}): CatalogItem => ({
      id: "mercadona", name: "Mercadona", category: "supermarket", status: "installable", installed: true,
      description: "Pontix connector for Mercadona: Weekly shop.", ...over,
    });
    const tile = (over: Partial<AppState>) => catalogView(state(over));

    it("shows the panel's language, from the installed module", () => {
      const module = { ...MERCADONA, descriptions: { en: "Your weekly shop.", es: "Tu compra semanal." } };
      expect(tile({ locale: "es", modules: [module], catalog: [registry()] })).toContain("Tu compra semanal.");
      const en = tile({ locale: "en", modules: [module], catalog: [registry()] });
      expect(en).toContain("Your weekly shop.");
      expect(en).not.toContain("Tu compra semanal.");
    });

    it("falls back to English when the panel's language is missing", () => {
      const module = { ...MERCADONA, descriptions: { en: "Your weekly shop." } };
      expect(tile({ locale: "es", modules: [module], catalog: [] })).toContain("Your weekly shop.");
    });

    it("uses the registry's sentences for a connector that is not installed", () => {
      const item = registry({ id: "wallapop", name: "Wallapop", installed: false, descriptions: { en: "Listings.", es: "Anuncios." } });
      expect(tile({ locale: "es", modules: [], catalog: [item] })).toContain("Anuncios.");
      expect(tile({ locale: "en", modules: [], catalog: [item] })).toContain("Listings.");
    });

    it("prefers the module's English to the registry's panel language", () => {
      const module = { ...MERCADONA, descriptions: { en: "From the module." } };
      const item = registry({ descriptions: { es: "Del registro." } });
      expect(tile({ locale: "es", modules: [module], catalog: [item] })).toContain("From the module.");
    });

    it("falls back to the package description, prefix stripped, without any", () => {
      const html = tile({ locale: "es", modules: [MERCADONA], catalog: [registry()] });
      expect(html).toContain("Weekly shop.");
      expect(html).not.toContain("Pontix connector for");
    });

    it("searches the text that is shown, not the other language", () => {
      const module = { ...MERCADONA, descriptions: { en: "Your weekly shop.", es: "Tu compra semanal." } };
      const ids = (html: string) => [...html.matchAll(/data-id="([^"]+)"/g)].map((m) => m[1]);
      expect(ids(tile({ locale: "es", modules: [module], catalog: [], catalogQuery: "compra semanal" }))).toContain("mercadona");
      expect(ids(tile({ locale: "es", modules: [module], catalog: [], catalogQuery: "weekly shop" }))).not.toContain("mercadona");
    });
  });

  it("shows a disabled Installing button, and no Install, while an install runs", () => {
    const item: CatalogItem = {
      id: "wallapop", name: "Wallapop", category: "marketplace", status: "installable",
      package: "@pontix/adapter-wallapop", installed: false, install: { kind: "button", command: "pnpm add x" },
    };
    const html = catalogView(state({ modules: [], catalog: [item], catalogInstalling: ["wallapop"] }));

    expect(html).toMatch(/<button class="primary narrow" data-install-run="wallapop" disabled>Installing…<\/button>/);
    expect(html).not.toContain(">Install</button>");
  });

  it("keeps a failed install's message and output through a redraw", () => {
    const item: CatalogItem = {
      id: "wallapop", name: "Wallapop", category: "marketplace", status: "installable",
      package: "@pontix/adapter-wallapop", installed: false, install: { kind: "button", command: "pnpm add x" },
    };
    const html = catalogView(state({ modules: [], catalog: [item], catalogFailures: { wallapop: { message: "boom", output: "<E>" } } }));

    expect(html).toContain("boom");
    expect(html).toContain("<pre>&lt;E&gt;</pre>");
    expect(html).toContain(">Install</button>");
  });

  it("treats a category that is no longer listed as All", () => {
    const html = catalogView(state({ catalogCategory: "gone" }));

    expect(ids(html)).toEqual(["mercadona", "playtomic", "masmovil", "lupa"]);
    expect(html).toMatch(/data-cat-filter="" aria-pressed="true"/);
    expect(html).not.toContain('aria-pressed="true"><');
  });

  it("keeps the same results container id the page redraws", () => {
    expect(catalogView(state())).toContain(`<div id="${CATALOG_RESULTS_ID}">${catalogResults(state())}</div>`);
  });
});

describe("installing from the catalogue", () => {
  const live = (over: Partial<CatalogItem>): CatalogItem => ({
    id: "wallapop",
    name: "Wallapop",
    category: "marketplace",
    status: "installable",
    package: "@pontix/adapter-wallapop",
    installed: false,
    ...over,
  });
  const render = (item: CatalogItem, over: Partial<AppState> = {}): string =>
    catalogView(state({ modules: [], catalog: [item], ...over }));

  it("offers an Install button with the exact command for a button descriptor", () => {
    const html = render(live({ install: { kind: "button", command: "pnpm add @pontix/adapter-wallapop@1.2.3" } }));

    expect(html).toContain('data-install-run="wallapop"');
    expect(html).toContain(">Install</button>");
    expect(html).toContain("<code");
    expect(html).toContain("pnpm add @pontix/adapter-wallapop@1.2.3");
  });

  it("offers an Install button for a layer descriptor, naming the package and not a command", () => {
    const html = render(
      live({ install: { kind: "layer", package: "@pontix/adapter-wallapop", version: "1.2.3" } }),
      { container: true },
    );

    expect(html).toContain('data-install-run="wallapop"');
    expect(html).toContain(">Install</button>");
    expect(html).toContain("@pontix/adapter-wallapop@1.2.3");
    expect(html).toContain("verified official package into its module layer");
    expect(html).not.toContain("Arrives with the next Pontix image");
    expect(html).not.toContain("Pontix will run:");
  });

  it("shows a running layer install as busy, with its failure beside the button", () => {
    const install = { kind: "layer" as const, package: "@pontix/adapter-wallapop", version: "1.2.3" };
    const busy = render(live({ install }), { container: true, catalogInstalling: ["wallapop"] });
    expect(busy).toMatch(/data-install-run="wallapop" disabled>Installing/);

    const failed = render(live({ install }), {
      container: true,
      catalogFailures: { wallapop: { message: "This version needs a new image." } },
    });
    expect(failed).toContain("The install failed: This version needs a new image.");
    expect(failed).toContain('data-install-run="wallapop">Install</button>');
  });

  it("says Instalar in Spanish for a layer descriptor", () => {
    const html = render(live({ install: { kind: "layer", package: "@pontix/adapter-wallapop", version: "1.2.3" } }), {
      container: true,
      locale: "es",
    });
    expect(html).toContain(">Instalar</button>");
    expect(html).toContain("capa de módulos");
  });

  it("says why nothing can be installed, with no button, for an unfit descriptor", () => {
    const html = render(live({ install: { kind: "unfit", reason: "no_compatible_version" } }));

    expect(html).not.toContain("data-install-run");
    expect(html).toContain("No published version fits this image");
  });

  it("offers no button for a manual descriptor, and shows its message and command", () => {
    const html = render(
      live({ install: { kind: "manual", reason: "checkout", message: "Run it from the repository.", command: "git pull" } }),
    );

    expect(html).not.toContain("data-install-run");
    expect(html).toContain("Run it from the repository.");
    expect(html).toContain("<code>git pull</code>");
  });

  it("falls back to the generic instruction for a manual descriptor without a message", () => {
    const html = render(live({ install: { kind: "manual", reason: "yarn" } }));

    expect(html).toContain("Install it yourself:");
  });

  it("shows version and description when the registry gave them", () => {
    const html = render(live({ version: "1.2.3", description: "Search and favourites.", install: { kind: "button", command: "x" } }));

    expect(html).toContain("Search and favourites.");
    expect(html).toContain("marketplace · v1.2.3");
  });

  it("escapes what the registry supplies", () => {
    const html = render(live({ description: "<img src=x onerror=1>", install: { kind: "button", command: "a\"b" } }));

    expect(html).not.toContain("<img");
    expect(html).not.toContain('a"b');
  });

  it("does not offer an installed entry again", () => {
    const html = catalogView(state({ catalog: [live({ id: "mercadona", installed: true })] }));

    expect(html.match(/data-id="mercadona"/g)).toHaveLength(1);
    expect(html).not.toContain("data-install-run");
  });

  it("says a connector installed a moment ago needs a restart, with no second Install", () => {
    const html = render(live({ install: { kind: "button", command: "x" } }), { installedNow: ["wallapop"] });

    expect(html).not.toContain("data-install-run");
    expect(html).toContain("installed — restart your MCP client to load it");
  });

  it("says the list may be incomplete only when the registry was offline", () => {
    const item = live({ install: { kind: "button", command: "x" } });

    expect(render(item, { registry: "offline" })).toContain("npm could not be reached");
    expect(render(item, { registry: "live" })).not.toContain("npm could not be reached");
  });

  it("speaks Spanish with tu, not voseo", () => {
    const html = render(live({ install: { kind: "button", command: "x" } }), { locale: "es", registry: "offline" });

    expect(html).toContain(">Instalar</button>");
    expect(html).toContain("no se pudo contactar con npm");
  });
});

describe("the activity pane", () => {
  it("says nothing was reported rather than reporting zero calls", () => {
    const html = activityView(state());

    // A server that never ran and a server that ran and did nothing are
    // different things, and reporting the first as the second sends somebody
    // looking for a bug in the second.
    expect(html).toContain("No call has been recorded yet.");
    expect(html).not.toContain("<table>");
  });

  it("says whether pontix is serving right now, which the age cannot", () => {
    // A stdio server writes when it starts and when a tool is called, and
    // nothing in between — so a server up for an hour and idle looks exactly
    // like one that died an hour ago. Only the recorded process id separates
    // them, and that is the first thing anybody opening this pane wants.
    const base = { reported: true, events: [], drift: [] };

    expect(activityView(state({ locale: "es", activity: { ...base, running: true } }))).toContain("sirviendo");
    const stopped = activityView(state({ locale: "es", activity: { ...base, running: false } }));

    expect(stopped).toContain("no está sirviendo");
    // And the obvious next move is one this panel cannot offer, so it says so
    // rather than leaving somebody hunting for a Start button.
    expect(stopped).toContain("tu cliente de IA");
  });

  it("headlines the calls shown and the age of the newest one, not of the status file", () => {
    const calls = [
      { at: Date.now() - 2 * 86_400_000, module: "m", tool: "newest_tool", outcome: "ok" as const, durationMs: 3 },
      { at: Date.now() - 3 * 86_400_000, module: "m", tool: "older_tool", outcome: "ok" as const, durationMs: 3 },
    ];
    const html = activityView(state({ activity: { reported: true, running: false, ageMs: 5_000, events: calls, drift: [] } }));

    expect(html).toContain("2 calls");
    expect(html).toContain("last call 2d ago");
    expect(html).not.toContain("5s ago");
    // Each row says how old it is, in days when it is days old.
    expect(html).toContain("3d ago");
    expect(html).toContain("kept across restarts");
    expect(activityView(state({ locale: "es", activity: { reported: true, events: calls, drift: [] } }))).toContain("última llamada hace 2d");
  });

  it("shows no age when there are no calls, and says none was recorded", () => {
    const html = activityView(state({ activity: { reported: true, running: true, ageMs: 43_200_000, events: [], drift: [] } }));

    expect(html).toContain("serving");
    expect(html).not.toContain("ago");
    expect(html).not.toContain("0 calls");
    expect(html).toContain("No call has been recorded yet. Calls appear here when your AI uses a tool.");
    expect(activityView(state({ locale: "es", activity: { reported: true, events: [], drift: [] } }))).toContain("Todavía no se ha registrado ninguna llamada");
  });

  it("lists history even when no server has reported", () => {
    const calls = [{ at: Date.now() - 1000, module: "m", tool: "past_tool", outcome: "ok" as const, durationMs: 3 }];
    const html = activityView(state({ activity: { reported: false, events: calls, drift: [] } }));

    expect(html).toContain("past_tool");
    expect(html).toContain("not serving");
  });

  it("escapes what the audit holds", () => {
    const hostile = { at: Date.now(), module: "m", tool: "<img src=x onerror=alert(1)>", outcome: "error" as const, durationMs: 1, code: "<script>x</script>" };
    const html = activityView(state({ activity: { reported: true, events: [hostile], drift: [] } }));

    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;img");
  });

  it("lets drift keep the red even while pontix is up", () => {
    // Serving and drifting is the worst combination, not a healthy one: a
    // mapper that stopped matching is answering questions wrongly right now.
    const drifted = {
      at: 1,
      module: "mercadona",
      tool: "mercadona_list_orders",
      outcome: "error" as const,
      durationMs: 1,
    };
    const html = activityView(
      state({ activity: { reported: true, running: true, events: [drifted], drift: [drifted] } }),
    );

    expect(html).toContain('class="lamp bad"');
  });

  it("separates a mapper that stopped matching from an upstream that was down", () => {
    const html = activityView(
      state({
        activity: {
          reported: true,
          events: [
            {
              at: 1,
              module: "mercadona",
              tool: "mercadona_list_orders",
              outcome: "error",
              durationMs: 12,
              code: "upstream_changed",
              detail: "field missing. Keys received: id, date",
            },
            {
              at: 2,
              module: "mercadona",
              tool: "mercadona_get_customer",
              outcome: "error",
              durationMs: 9,
              code: "upstream_unavailable",
              detail: "connection refused",
            },
          ],
          drift: [
            {
              at: 1,
              module: "mercadona",
              tool: "mercadona_list_orders",
              outcome: "error",
              durationMs: 12,
              code: "upstream_changed",
              detail: "field missing. Keys received: id, date",
            },
          ],
        },
      }),
    );

    // Drift gets its own panel above everything: it is the failure this project
    // exists to make visible, not one error among many.
    expect(html).toMatch(/<div class="drift">[\s\S]*mercadona_list_orders/);
    expect(html).toContain("id, date");
    expect(html.indexOf('class="drift"')).toBeLessThan(html.indexOf("<table>"));
    // And the one that was merely down is in the table, not the panel.
    expect(html).not.toMatch(/<div class="drift">[\s\S]*mercadona_get_customer[\s\S]*<\/div>/);
    expect(html).toContain("connection refused");
  });
});

describe("every pane, in every language it speaks", () => {
  const panes = (locale: Locale) => {
    const s = state({ locale, canStore: true });
    return [modulesView(s), activityView(s), catalogView(s), navMarkup(s)];
  };

  it("leaves no placeholder unsubstituted", () => {
    // The failure this catches: `{a}` reaching the page as text because
    // something rendered a template without substituting it. It used to also
    // catch a regexp whose backslashes were eaten inside the page's template
    // literal — that cannot happen now, because the regexp is compiled code.
    for (const locale of LOCALES) {
      for (const pane of panes(locale)) {
        expect(pane.match(/\{[a-z]+\}/g) ?? [], locale).toEqual([]);
      }
    }
  });

  it("translates every surface, the sidebar included", () => {
    const [esModules, esActivity, esCatalog, esNav] = panes("es");
    const [enModules, enActivity, enCatalog, enNav] = panes("en");

    for (const [surface, spanish, english] of [
      ["modules", esModules, enModules],
      ["activity", esActivity, enActivity],
      ["catalog", esCatalog, enCatalog],
      ["nav", esNav, enNav],
    ] as const) {
      expect(spanish, surface).not.toBe(english);
    }
    expect(esNav).toContain("Módulos");
    expect(esNav).toContain("Actividad");
    expect(esNav).toContain("Catálogo");
    expect(enNav).toContain("Modules");
    expect(esCatalog).toContain("peticiones capturadas");
  });
});

describe("the sidebar", () => {
  it("counts what is ready out of what is added, not what is installed", () => {
    // Two connectors installed, one added, and it is missing a password.
    expect(navMarkup(state())).toContain('class="badge">0/1<');
  });

  it("counts each catalogue connector once, installed or not", () => {
    // The catalogue lists an installed connector too; it is one tile, so one in the count.
    const installedTwice = { ...CATALOG[0]!, id: MERCADONA.id, installed: true };
    const s = state({ catalog: [...CATALOG, installedTwice] });
    const ids = new Set([...s.modules.map((m) => m.id), ...s.catalog.map((c) => c.id)]);
    expect(navMarkup(s)).toContain(`class="badge">${ids.size}<`);
    expect(ids.size).toBeLessThan(s.modules.length + s.catalog.length);
  });

  it("offers every section, and only sections with data", () => {
    // The sections must match the endpoints the panel serves: a section with no
    // endpoint behind it is an empty pane, and an endpoint with no section is
    // unreachable data.
    const html = navMarkup(state());

    for (const id of ["modules", "activity", "catalog", "files", "connect"]) {
      expect(html, id).toContain(`data-go="${id}"`);
    }
    // No Health section until the auth lifecycle and the limiter budget are
    // actually reported. An empty section reads as a broken one.
    expect(html).not.toContain('data-go="health"');
  });

  it("draws its own six icons and no service's artwork", () => {
    // The rule this pins: a connector is drawn from lettering and colours
    // sampled off a real asset, never from artwork traced by hand. Five SVGs
    // is the whole nav; a sixth means somebody drew a logo from memory.
    expect((navMarkup(state()).match(/<svg/g) ?? []).length).toBe(6);
    for (const pane of [modulesView(state()), catalogView(state())]) {
      expect(pane).not.toContain("<svg");
    }
  });

  it("shows the drift count when there is any, because that is the urgent number", () => {
    const drifted = {
      at: 1,
      module: "mercadona",
      tool: "mercadona_list_orders",
      outcome: "error" as const,
      durationMs: 1,
    };
    const html = navMarkup(
      state({ activity: { reported: true, events: [drifted, drifted, drifted], drift: [drifted] } }),
    );

    expect(html).toContain('class="badge hot">1<');
  });
});

describe("update notices", () => {
  const withVersion = (install: "npm" | "checkout" | undefined): PanelModule => ({
    ...MERCADONA,
    package: "@pontix/adapter-mercadona",
    version: "0.1.0",
    ...(install === undefined ? {} : { install }),
    enabled: true,
  });
  const newer = { mercadona: { latest: "0.2.0", updateAvailable: true } };

  it("shows the installed version and says nothing when there is no update", () => {
    const html = modulesView(state({ modules: [withVersion("npm")] }));
    expect(html).toContain("v0.1.0");
    expect(html).not.toContain("Update available");
    expect(html).not.toContain("data-update=");
  });

  it("badges the update and gives the repository commands for a checkout", () => {
    const html = modulesView(state({ modules: [withVersion("checkout")], updates: newer }));
    expect(html).toContain("Update available: v0.1.0 → v0.2.0");
    expect(html).toContain('data-install="checkout"');
    expect(html).toContain("git pull &amp;&amp; pnpm install &amp;&amp; pnpm -r build");
    expect(html).toContain("restarts the pontix server");
  });

  it("offers the Update button, with the command it will run, only for an npm install", () => {
    const planned = { mercadona: { ...newer["mercadona"], command: "pnpm add @pontix/adapter-mercadona@0.2.0" } };
    const html = modulesView(state({ modules: [withVersion("npm")], updates: planned }));
    expect(html).toContain('data-install="npm"');
    expect(html).toContain("pnpm add @pontix/adapter-mercadona@0.2.0");
    expect(html).toContain('data-update-run="mercadona"');
    expect(html).toContain(">Update</button>");

    const checkout = modulesView(state({ modules: [withVersion("checkout")], updates: planned }));
    expect(checkout).not.toContain("data-update-run");
  });

  it("shows no button before the server's plan arrives, only the plain command", () => {
    const html = modulesView(state({ modules: [withVersion("npm")], updates: newer }));
    expect(html).toContain("npm install @pontix/adapter-mercadona@0.2.0");
    expect(html).not.toContain("data-update-run");
  });

  it("shows the manual instruction instead of a button when the panel will not update (yarn)", () => {
    const manual = { mercadona: { ...newer["mercadona"], manual: "Update with yarn: yarn add @pontix/adapter-mercadona@0.2.0" } };
    const html = modulesView(state({ modules: [withVersion("npm")], updates: manual }));
    expect(html).toContain("Update with yarn: yarn add");
    expect(html).not.toContain("data-update-run");
  });

  it("has no button in a container", () => {
    const planned = { mercadona: { ...newer["mercadona"], command: "npm install x" } };
    const html = modulesView(state({ modules: [withVersion("npm")], updates: planned, container: true }));
    expect(html).not.toContain("data-update-run");
  });

  it("says to rebuild the image in a container, whatever the install kind", () => {
    const html = modulesView(state({ modules: [withVersion("npm")], updates: newer, container: true }));
    expect(html).toContain("Rebuild the image");
    expect(html).not.toContain("npm install @pontix");
  });

  it("treats an unknown install kind as a checkout rather than claiming npm", () => {
    const html = modulesView(state({ modules: [withVersion(undefined)], updates: newer }));
    expect(html).toContain("git pull");
  });

  it("renders in Spanish too", () => {
    const html = modulesView(state({ locale: "es", modules: [withVersion("checkout")], updates: newer }));
    expect(html).toContain("Actualización disponible: v0.1.0 → v0.2.0");
  });
});

describe("Mercadona, which signs in through a browser", () => {
  // What `pontix inspect` reports for it: a single secret refresh token that
  // only signing in can set, and a login `pontix login --io=json` can run.
  const token = (set: boolean) => ({
    name: "refreshToken",
    env: "PONTIX_MERCADONA_REFRESH_TOKEN",
    required: true,
    secret: true,
    setBy: "login" as const,
    set,
  });
  const merca = (set: boolean): PanelModule => ({
    ...MERCADONA,
    interactiveLogin: true,
    credentials: [token(set)],
    accounts: [{ name: "default", primary: true, credentials: [token(set)] }],
  });

  it("offers the sign-in button and no input, with only a state line", () => {
    const html = modulesView(state({ canStore: true, modules: [merca(false)] }));

    expect(html).toContain('class="primary narrow" data-connect="mercadona"');
    expect(html).toContain('data-steps="mercadona"');
    expect(html).toContain('class="login-state unset">Not connected<');
    // The module's own switch and the add-account box are inputs; no credential box is.
    expect(html).not.toContain('class="cred"');
    expect(html).not.toContain("data-field=");
    expect(html).not.toContain("data-save=");
    expect(html).not.toContain("PONTIX_MERCADONA_REFRESH_TOKEN");
    expect(html).not.toContain("PONTIX_MERCADONA_EMAIL");
    expect(html).not.toContain("PONTIX_MERCADONA_PASSWORD");
  });

  it("says it is connected once the token is stored, and offers to sign in again", () => {
    const es = modulesView(state({ canStore: true, modules: [merca(true)], locale: "es" }));

    expect(es).toContain('class="login-state set">Conectado<');
    expect(es).toContain('data-connect="mercadona" data-account="default">Volver a iniciar sesión con Mercadona<');
  });
});

describe("a connector whose site asked for a human check", () => {
  const checked = (needed: boolean): PanelModule => ({
    ...MERCADONA,
    id: "iryo",
    displayName: "Iryo",
    humanCheck: { url: "https://www.iryo.eu/challenge", cookie: "cf_clearance" },
    ...(needed ? { humanCheckNeeded: true as const } : {}),
  });

  it("offers the button and says what happens, in either language", () => {
    const en = modulesView(state({ canStore: true, modules: [checked(true)], locale: "en" }));
    const es = modulesView(state({ canStore: true, modules: [checked(true)], locale: "es" }));

    expect(en).toContain('data-human-check="iryo"');
    expect(en).toContain('data-human-check-run="iryo">Confirm you&#39;re human<');
    expect(en).toContain("You tick the box yourself, once");
    expect(es).toContain('data-human-check-run="iryo">Confirmá que sos una persona<');
  });

  it("shows no notice until a call needed it, but keeps the place its result is written", () => {
    const html = modulesView(state({ canStore: true, modules: [checked(false)] }));

    expect(html).not.toContain("data-human-check-run");
    expect(html).toContain('data-human-check-note="iryo"');
  });

  it("draws nothing for a connector that declares no check", () => {
    const html = modulesView(state({ canStore: true, modules: [MERCADONA] }));

    expect(html).not.toContain("data-human-check");
  });
});

describe("a connector with an interactive login", () => {
  const field = (name: string, setBy?: "login") => ({
    name,
    env: `PONTIX_TG_${name.toUpperCase()}`,
    required: true,
    secret: true,
    set: false,
    ...(setBy === undefined ? {} : { setBy }),
  });
  const TG: PanelModule = {
    ...MERCADONA,
    id: "telegram",
    displayName: "Telegram",
    interactiveLogin: true,
    credentials: [field("apiId"), field("session", "login")],
    accounts: [{ name: "personal", primary: true, credentials: [field("apiId"), field("session", "login")] }],
  };

  it("offers to sign in with the service, in either language, with a place for its steps", () => {
    const en = modulesView(state({ canStore: true, modules: [TG], locale: "en" }));
    const es = modulesView(state({ canStore: true, modules: [TG], locale: "es" }));

    expect(en).toContain('data-connect="telegram"');
    expect(en).toContain(">Sign in with Telegram<");
    expect(es).toContain(">Iniciar sesión con Telegram<");
    expect(en).toContain('data-steps="telegram"');
  });

  it("finds each account's own note, button and steps by module and account", () => {
    const two: PanelModule = {
      ...TG,
      accounts: [
        { name: "personal", primary: true, credentials: TG.credentials },
        { name: "work", primary: false, credentials: TG.credentials },
      ],
    };
    const html = modulesView(state({ canStore: true, modules: [two] }));
    for (const account of ["personal", "work"]) {
      for (const [part, attribute] of [["button", "data-connect"], ["note", "data-connect-note"], ["steps", "data-steps"]] as const) {
        expect(connectSelector(part, "telegram", account)).toBe(`[${attribute}="telegram"][data-account="${account}"]`);
        // The markup carries exactly the attribute pair the selector asks for.
        expect(html).toContain(`${attribute}="telegram" data-account="${account}"`);
      }
    }
    expect(html.match(/data-connect-note=/g)).toHaveLength(2);
  });

  it("offers it to no connector that does not declare one", () => {
    expect(modulesView(state({ canStore: true, modules: [MERCADONA] }))).not.toContain("data-connect");
  });

  it("shows a login-set field as set or unset with no input, and keeps the others", () => {
    const html = modulesView(state({ canStore: true, modules: [TG] }));

    expect(html).toContain('data-field="apiId"');
    expect(html).not.toContain('data-field="session"');
    expect(html).not.toContain("PONTIX_TG_SESSION");
  });

  it("keeps Save and a quiet Connect while some field is still typed", () => {
    const html = modulesView(state({ canStore: true, modules: [TG] }));

    expect(html).toContain('data-save="telegram"');
    expect(html).toContain('class="quiet narrow" data-connect="telegram"');
  });

  it("makes Connect the one way in when it sets every field", () => {
    const all = [field("apiId", "login"), field("session", "login")];
    const only: PanelModule = { ...TG, credentials: all, accounts: [{ name: "personal", primary: true, credentials: all }] };
    const html = modulesView(state({ canStore: true, modules: [only] }));

    expect(html).not.toContain("data-save=");
    expect(html).not.toContain('class="cred"');
    expect(html).not.toContain("Leave a box empty");
    expect(html).toContain('class="primary narrow" data-connect="telegram"');
    expect(html).toContain('data-check="telegram"');
    // A state line is all there is: nobody types these, so no variable names.
    expect(html).toContain('class="login-state unset">Not connected<');
    expect(html).not.toContain('<details class="tech">');
    expect(html).not.toContain("PONTIX_TG_");
    expect(html).not.toContain("Set by Connect");

    const done = all.map((f) => ({ ...f, set: true }));
    const live: PanelModule = { ...only, credentials: done, accounts: [{ name: "personal", primary: true, credentials: done }] };
    const es = modulesView(state({ canStore: true, modules: [live], locale: "es" }));
    expect(es).toContain('class="login-state set">Conectado<');
    expect(es).toContain('class="quiet narrow" data-connect="telegram" data-account="personal">Volver a iniciar sesión con Telegram<');

    const draft = modulesView(state({ canStore: true, modules: [only], drafts: { telegram: ["work"] } }));
    expect(draft).toContain("The account exists once it is connected.");
    expect(draft).not.toContain("data-save=");
  });

  it("does the same for an account that exists only as a draft", () => {
    const html = modulesView(state({ canStore: true, modules: [TG], drafts: { telegram: ["work"] } }));

    expect(html).not.toContain('data-field="session"');
  });
});

describe("a connector whose sign-in stores its fields", () => {
  const token = { name: "refresh_token", env: "PONTIX_NOTEBOOK_REFRESH_TOKEN", required: true, secret: true, set: false, setBy: "login" as const };
  const clientId = { name: "client_id", env: "PONTIX_NOTEBOOK_CLIENT_ID", required: true, secret: false, set: false };

  it("drops Save and makes the sign-in button the primary one when it stores every field", () => {
    const only = single({ ...NOTEBOOK, credentials: [token] });
    const html = modulesView(state({ canStore: true, modules: [only] }));

    expect(html).not.toContain("data-save=");
    expect(html).not.toContain('class="cred"');
    expect(html).toContain('class="primary narrow" data-signin="notebook"');
    expect(html).toContain(">Not connected<");
    expect(html).not.toContain("Set by");
  });

  it("keeps the typed fields' boxes and marks only the stored one when mixed", () => {
    const mixed = single({ ...NOTEBOOK, credentials: [clientId, token] });
    const html = modulesView(state({ canStore: true, modules: [mixed], locale: "es" }));

    expect(html).toContain('data-save="notebook"');
    expect(html).toContain('data-field="client_id"');
    expect(html).not.toContain('data-field="refresh_token"');
    expect(html).toContain('class="login-state unset">Falta: Client id<');
    expect(html).toContain('class="quiet narrow" data-signin="notebook"');
  });
});

describe("an account a person types values into", () => {
  const field = (name: string, set: boolean, required = true) => ({
    name,
    env: `PONTIX_DUIN_${name.toUpperCase()}`,
    required,
    secret: name === "password",
    set,
  });
  const duin = (credentials: ReturnType<typeof field>[]): PanelModule =>
    single({ ...MERCADONA, id: "duin", displayName: "DUIN", credentials });
  const outsideFold = (html: string): string => html.replace(/<details class="tech">[\s\S]*?<\/details>/g, "");

  it("leads with what is missing, by the name a person reads", () => {
    const html = modulesView(state({ canStore: true, modules: [duin([field("email", true), field("password", false)])] }));

    expect(html).toContain('class="login-state unset">Missing: Password<');
    expect(outsideFold(html)).toContain("<td>Email</td>");
    expect(html).not.toContain("PONTIX_DUIN_EMAIL");
    expect(html).not.toContain('<details class="tech">');
  });

  it("says it is ready once every required field is set, in either language", () => {
    const all = duin([field("email", true), field("password", true)]);

    expect(modulesView(state({ canStore: true, modules: [all] }))).toContain('class="login-state set">Ready<');
    const es = modulesView(state({ canStore: true, modules: [all], locale: "es" }));
    expect(es).toContain('class="login-state set">Listo<');
    expect(es).toContain("<td>Contraseña</td>");
  });

  it("keeps the optional boxes behind a fold, where Save still reads them, and names no variable", () => {
    const html = modulesView(
      state({ canStore: true, modules: [duin([field("email", true), field("password", true), field("baseUrl", false, false)])] }),
    );
    const fold = html.slice(html.indexOf('<details class="tech">'), html.indexOf("</details>"));

    expect(fold).toContain("More options");
    expect(html).not.toContain("PONTIX_DUIN_");
    expect(fold).toContain('data-field="baseUrl"');
    expect(outsideFold(html)).not.toContain('data-field="baseUrl"');
    expect(html).toContain('data-save="duin"');
  });

  it("spells out a key it has no word for", () => {
    const html = modulesView(state({ canStore: true, modules: [duin([field("member_number", false)])] }));

    expect(html).toContain("Missing: Member number");
  });

  it("asks for the sign-in once the typed fields are in", () => {
    const token = { name: "refreshToken", env: "PONTIX_NOTEBOOK_REFRESH_TOKEN", required: true, secret: true, set: false, setBy: "login" as const };
    const id = { name: "clientId", env: "PONTIX_NOTEBOOK_CLIENT_ID", required: true, secret: false, set: true };
    const html = modulesView(state({ canStore: true, modules: [single({ ...NOTEBOOK, credentials: [id, token] })] }));

    expect(html).toContain('class="login-state unset">Sign in with Notebook to finish<');
  });

  it("shows the variable names up front where values come from the environment file", () => {
    const html = modulesView(state({ canStore: false, modules: [duin([field("email", true), field("password", false)])] }));

    expect(html).not.toContain("login-state");
    expect(html).toContain("PONTIX_DUIN_EMAIL");
  });
});

describe("the module layer in a container", () => {
  const running = (over: Partial<PanelModule> = {}): PanelModule => ({
    ...MERCADONA,
    package: "@pontix/adapter-mercadona",
    version: "0.5.0",
    install: "layer",
    previousVersion: "0.4.0",
    enabled: true,
    ...over,
  });
  const installable = { mercadona: { latest: "0.6.0", updateAvailable: true, layer: true as const } };

  it("offers the in-place Update button instead of the rebuild text", () => {
    const html = modulesView(state({ modules: [running()], updates: installable, container: true, moduleUpdates: true }));
    expect(html).toContain('data-install="layer"');
    expect(html).toContain('data-update-run="mercadona"');
    expect(html).toContain("apply it live");
    expect(html).not.toContain("Rebuild the image");
    expect(html).not.toContain("restarts the pontix server");
  });

  it("says what runs, with no mention of an image, and offers no way back while none is kept", () => {
    const { previousVersion: _kept, ...none } = running();
    const html = modulesView(state({ modules: [none], container: true, moduleUpdates: true }));
    expect(html).toContain("Running v0.5.0.");
    expect(html).not.toContain("data-rollback-run");
    expect(html).not.toMatch(/image/i);
  });

  it("offers going back to the kept version as a discreet link naming both versions, not a button", () => {
    const html = modulesView(state({ modules: [running()], container: true, moduleUpdates: true }));
    expect(html).toContain("Running v0.5.0.");
    expect(html).toContain('data-rollback-run="mercadona"');
    expect(html).toMatch(/<a [^>]*data-rollback-run="mercadona"[^>]*>Trouble with v0\.5\.0\? Go back to v0\.4\.0<\/a>/);
    expect(html).not.toMatch(/<button[^>]*data-rollback-run/);
    expect(html).toContain('data-rollback-note="mercadona"');
    expect(html).not.toMatch(/image/i);
  });

  describe("a connector only the layer has", () => {
    const layerOnly = (over: Partial<PanelModule> = {}): PanelModule => {
      const { previousVersion: _kept, ...rest } = running();
      return { ...rest, layerOnly: true, ...over };
    };

    it("offers Uninstall, and no way back while no earlier version is kept", () => {
      const html = modulesView(state({ modules: [layerOnly()], container: true, moduleUpdates: true }));
      expect(html).toContain("Running v0.5.0.");
      expect(html).toContain('data-uninstall-run="mercadona"');
      expect(html).toContain(">Uninstall</button>");
      expect(html).toContain('data-uninstall-note="mercadona"');
      expect(html).not.toContain("data-rollback-run");
      expect(html).not.toMatch(/image/i);
    });

    it("offers both Back and Uninstall when an earlier version is kept", () => {
      const html = modulesView(state({ modules: [layerOnly({ previousVersion: "0.4.0" })], container: true, moduleUpdates: true }));
      expect(html).toContain(">Trouble with v0.5.0? Go back to v0.4.0</a>");
      expect(html).toContain('data-uninstall-run="mercadona"');
    });

    it("says what runs without a button when updates are off", () => {
      const html = modulesView(state({ modules: [layerOnly({ previousVersion: "0.4.0" })], container: true, moduleUpdates: false }));
      expect(html).toContain("Running v0.5.0.");
      expect(html).not.toContain("data-uninstall-run");
      expect(html).not.toContain("data-rollback-run");
    });

    it("still offers the in-place Update for a newer version", () => {
      const html = modulesView(state({ modules: [layerOnly()], updates: installable, container: true, moduleUpdates: true }));
      expect(html).toContain('data-update-run="mercadona"');
      expect(html).toContain('data-uninstall-run="mercadona"');
    });

    it("never offers Uninstall for a layer copy that is not layer-only", () => {
      const html = modulesView(state({ modules: [running()], container: true, moduleUpdates: true }));
      expect(html).not.toContain("data-uninstall-run");
      expect(html).toContain("data-rollback-run");
    });

    it("speaks Spanish too", () => {
      const html = modulesView(state({ locale: "es", modules: [layerOnly({ previousVersion: "0.4.0" })], container: true, moduleUpdates: true }));
      expect(html).toContain("Ejecutando v0.5.0.");
      expect(html).toContain(">¿Problemas con la v0.5.0? Volver a la v0.4.0</a>");
      expect(html).toContain(">Desinstalar</button>");
      expect(html).not.toMatch(/imagen/i);
    });
  });

  it("still says what runs, without the button, when updates are off", () => {
    const html = modulesView(state({ modules: [running()], container: true, moduleUpdates: false }));
    expect(html).toContain("Running v0.5.0.");
    expect(html).not.toContain("data-rollback-run");
  });

  it("says plainly there is no button when updates are off", () => {
    const html = modulesView(
      state({ modules: [running({ install: "npm" })], updates: { mercadona: { latest: "0.6.0", updateAvailable: true } }, container: true }),
    );
    expect(html).toContain("there is no Update button");
    expect(html).toContain("Rebuild the image");
    expect(html).not.toContain("data-update-run");
  });

  it("speaks Spanish too", () => {
    const html = modulesView(
      state({ locale: "es", modules: [running()], updates: installable, container: true, moduleUpdates: true }),
    );
    expect(html).toContain("Ejecutando v0.5.0.");
    expect(html).toContain("Volver a la v0.4.0");
    expect(html).toContain("lo aplicará en vivo");
  });
});

describe("tileDescription", () => {
  it("drops the official prefix that repeats the tile's name", () => {
    expect(tileDescription("Pontix connector for InfoJobs: searches public job offers.")).toBe("Searches public job offers.");
  });

  it("keeps any other description, and the whole text when nothing follows the prefix", () => {
    expect(tileDescription("Reads your calendar.")).toBe("Reads your calendar.");
    expect(tileDescription("Pontix connector for X:")).toBe("Pontix connector for X:");
  });
});

describe("a connector for a service the person hosts", () => {
  const url = { name: "serverUrl", env: "PONTIX_CI_SERVER_URL", required: true, secret: false, set: false, kind: "serverUrl" as const };
  const token = { name: "token", env: "PONTIX_CI_TOKEN", required: true, secret: true, set: false, setBy: "login" as const };
  const ci = (credentials: (typeof url | typeof token)[]) =>
    single({ ...NOTEBOOK, id: "ci", displayName: "CI", credentials, interactiveLogin: true, browserLogin: true });

  it("asks for the address in a box of its own kind, which the sign-in button waits for", () => {
    const html = modulesView(state({ canStore: true, modules: [ci([url, token])] }));

    const box = /<input class="cred"[^>]*data-field="serverUrl"[^>]*>/.exec(html)?.[0] ?? "";
    expect(box).toContain('type="url"');
    expect(box).toContain('autocomplete="off"');
    expect(box).toContain("aria-label=");
    expect(html).toContain('data-save="ci"');
    expect(html).toContain('data-signin="ci"');
  });

  it("keeps an ordinary field a text box and a secret a password box", () => {
    const plain = { ...url, name: "label", env: "PONTIX_CI_LABEL", kind: undefined } as unknown as typeof url;
    const html = modulesView(state({ canStore: true, modules: [ci([plain, { ...token, setBy: undefined, name: "secretOne" } as unknown as typeof token])] }));
    expect(/<input class="cred"[^>]*data-field="label"[^>]*>/.exec(html)?.[0]).toContain('type="text"');
    expect(/<input class="cred"[^>]*data-field="secretOne"[^>]*>/.exec(html)?.[0]).toContain('type="password"');
  });
});
