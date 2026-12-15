import { describe, expect, it } from "vitest";
import type { CatalogItem, PanelModule } from "./contract.js";
import { announceFor, errorText, nextConnection, step1Markup, suggestionRows, guideTools, type Connection, type GuideState } from "./guide.js";
import { GUIDE_SUGGESTIONS } from "./guide-suggestions.js";
import { LOCALES, STRINGS } from "./i18n.js";
import { emptyState, stringsFor, type AppState } from "./state.js";

const item = (id: string, over: Partial<CatalogItem> = {}): CatalogItem => ({
  id,
  name: id === "fuel" ? "Gasolineras" : "Renfe",
  category: "transport",
  status: "installable",
  package: `@pontix/adapter-${id}`,
  installed: false,
  install: { kind: "layer", package: `@pontix/adapter-${id}`, version: "0.1.0" },
  ...over,
});

const withoutInstall = (it: CatalogItem): CatalogItem => {
  const { install: _install, ...rest } = it;
  return rest;
};

const module = (id: string, enabled: boolean): PanelModule => ({ id, displayName: id === "fuel" ? "Gasolineras" : "Renfe", enabled }) as PanelModule;

function state(over: Partial<AppState> = {}, guide: Partial<GuideState> = {}): AppState {
  const base = emptyState("en");
  return { ...base, catalog: [item("fuel"), item("renfe")], guide: { ...base.guide, active: true, ...guide }, ...over };
}

describe("what the guide suggests", () => {
  it("is fuel and renfe, in that order, from one list", () => {
    expect(GUIDE_SUGGESTIONS).toEqual(["fuel", "renfe"]);
  });

  it("has words for every suggestion in every language", () => {
    for (const locale of LOCALES) {
      for (const id of GUIDE_SUGGESTIONS) {
        expect(STRINGS[locale].guide.connectors[id].what.length, `${locale}.${id}`).toBeGreaterThan(10);
        expect(STRINGS[locale].guide.connectors[id].example, `${locale}.${id}`).toMatch(/\?$/);
      }
    }
  });
});

describe("step 1", () => {
  it("starts with nothing ticked and Install off, so nothing installs without a click", () => {
    const html = step1Markup(state());
    expect(html).toContain('data-guide-pick="fuel"');
    expect(html).toContain('data-guide-pick="renfe"');
    expect(html).not.toMatch(/<input[^>]*checked/);
    expect(html).toMatch(/data-guide-install disabled/);
  });

  it("shows the title, 'Step 1 of 2', the one sentence and a heading for the question", () => {
    const html = step1Markup(state());
    expect(html).toContain("<h1");
    expect(html).toContain("Welcome to Pontix");
    expect(html).toContain("Step 1 of 2");
    expect(html).toContain("Pontix lets your AI assistant use real services");
    expect(html).toMatch(/<h2 id="guide-step-title" tabindex="-1">What do you want to connect\?<\/h2>/);
  });

  it("shows each connector's name, one plain sentence and an example question", () => {
    const html = step1Markup(state());
    expect(html).toContain("Gasolineras");
    expect(html).toContain("Finds the cheapest fuel near a place in Spain");
    expect(html).toContain("Where is the cheapest diesel near Valencia?");
    expect(html).toContain("Which trains go from Madrid to Seville tomorrow morning?");
  });

  it("gives each box a label and a description a screen reader reads with it", () => {
    const html = step1Markup(state());
    expect(html).toMatch(/<input type="checkbox" id="guide-pick-fuel"[^>]*aria-describedby="guide-desc-fuel"/);
    expect(html).toContain('<label for="guide-pick-fuel"');
    expect(html).toContain('id="guide-desc-fuel"');
  });

  it("enables Install once something is ticked, and keeps only what can be done", () => {
    const html = step1Markup(state({}, { selected: ["fuel"] }));
    expect(html).toMatch(/id="guide-pick-fuel"[^>]*checked/);
    expect(html).not.toMatch(/data-guide-install disabled/);
    expect(html).toContain("Continue without installing");
  });

  it("links to the full catalog and says that it ends the guide", () => {
    const html = step1Markup(state());
    expect(html).toContain("data-guide-catalog");
    expect(html).toContain("See all connectors");
    expect(html).toContain("This ends the guide");
  });

  it("is in neutral Spanish with tú in Spanish", () => {
    const html = step1Markup(state({ locale: "es" }));
    expect(html).toContain("Paso 1 de 2");
    expect(html).toContain("¿Qué quieres conectar?");
    expect(html).toContain("Continuar sin instalar");
    expect(html).toContain("¿Dónde está el diésel más barato cerca de Valencia?");
    expect(html).toContain("Instalar");
  });

  it("offers Skip and a language choice on every step", () => {
    const html = guideTools(state());
    expect(html).toContain("data-guide-skip");
    expect(html).toContain('aria-label="Skip this guide and go to Pontix"');
    expect(html).toContain('<select id="guideLang">');
    expect(html).toContain('<option value="es">');
  });
});

describe("what each suggestion can do", () => {
  const rows = (over: Partial<AppState>) => suggestionRows({ ...state(), ...over });

  it("can be installed when the catalog has a way to", () => {
    expect(rows({}).map((row) => row.action)).toEqual(["install", "install"]);
  });

  it("is already done when installed and on, and only needs turning on when installed and off", () => {
    const found = rows({ modules: [module("fuel", true), module("renfe", false)] });
    expect(found[0]).toMatchObject({ id: "fuel", note: "rowInstalled" });
    expect(found[0]?.action).toBeUndefined();
    expect(found[1]).toMatchObject({ id: "renfe", action: "enable", note: "rowOff" });
  });

  it("says so, and offers nothing, when the catalog is offline", () => {
    const found = rows({ registry: "offline" });
    expect(found.map((row) => row.note)).toEqual(["rowOffline", "rowOffline"]);
    const html = step1Markup(state({ registry: "offline" }));
    expect(html).toContain("data-guide-offline");
    expect(html).toContain("cannot reach the connector catalog");
    expect(html).toMatch(/id="guide-pick-fuel"[^>]*disabled/);
    // The way on is still there.
    expect(html).toContain("Continue without installing");
  });

  it("says so when there is no version that fits, in the row, and lets the person go on", () => {
    const html = step1Markup(
      state({ catalog: [item("fuel", { install: { kind: "unfit", reason: "no_compatible_version" } }), item("renfe")] }),
    );
    expect(html).toContain("No version of this connector works with this Pontix yet.");
    expect(html).toMatch(/id="guide-pick-fuel"[^>]*disabled/);
    expect(html).toContain("data-guide-continue");
  });

  it("cannot install what the panel will not run itself", () => {
    const found = rows({ catalog: [item("fuel", { install: { kind: "manual", reason: "checkout" } }), withoutInstall(item("renfe"))] });
    expect(found.map((row) => row.note)).toEqual(["rowManual", "rowMissing"]);
  });
});

describe("how an install run is shown", () => {
  it("shows each connector's own status, a plain error and a retry for the one that failed", () => {
    const html = step1Markup(
      state({}, {
        selected: ["fuel", "renfe"],
        progress: { fuel: { phase: "done" }, renfe: { phase: "failed", stage: "install", error: "registry_unavailable" } },
      }),
    );
    expect(html).toContain("Installed and on.");
    expect(html).toContain("Could not finish: Pontix could not reach the connector catalog.");
    expect(html).toContain('data-guide-retry="renfe"');
    expect(html).not.toContain('data-guide-retry="fuel"');
    // After an attempt the way on is Continue, and Install is gone.
    expect(html).not.toContain("data-guide-install");
    expect(html).toContain("data-guide-continue");
  });

  it("locks the boxes and the way on while it runs", () => {
    const html = step1Markup(state({}, { selected: ["fuel"], running: true, progress: { fuel: { phase: "installing" } } }));
    expect(html).toMatch(/id="guide-pick-fuel"[^>]*disabled/);
    expect(html).toMatch(/data-guide-continue disabled/);
    expect(html).not.toContain("data-guide-retry");
  });

  it("tells a restart apart from success", () => {
    expect(step1Markup(state({}, { progress: { fuel: { phase: "restart" } } }))).toContain("Installed. Restart Pontix to turn it on.");
  });

  it("puts an unknown failure in plain words, never the raw message", () => {
    const t = stringsFor(state());
    expect(errorText(t, "something_new")).toBe(t.guide.errors.other);
    expect(errorText(t, undefined)).toBe(t.guide.errors.other);
    expect(errorText(t, "registry_unavailable")).toBe(t.guide.errors.registry_unavailable);
  });

  it("announces what changed, for a screen reader", () => {
    const t = stringsFor(state());
    expect(announceFor(t, "Renfe", { phase: "done" })).toBe("Renfe is installed and on.");
    expect(announceFor(t, "Renfe", { phase: "failed", error: "network" })).toContain("Renfe could not be installed.");
    const off = announceFor(t, "Renfe", { phase: "failed", stage: "enable", error: "enable" });
    expect(off).toContain("turning it on failed");
    expect(off).not.toContain("could not be installed");
    expect(announceFor(t, "Renfe", { phase: "waiting" })).toBe("");
  });

  it("escapes a connector name from the catalog", () => {
    const html = step1Markup(state({ catalog: [item("fuel", { name: '<img src=x onerror=alert(1)>' }), item("renfe")] }));
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
  });
});

describe("the connection signal", () => {
  const supported = (lastAt?: number, client?: string) => ({ supported: true, ...(lastAt === undefined ? {} : { lastAt }), ...(client === undefined ? {} : { client }) });

  it("reads the first answer as the baseline, never as a connection", () => {
    expect(nextConnection({ status: "unknown" }, supported(100, "old"))).toEqual({ status: "waiting", baseline: 100 });
    expect(nextConnection({ status: "unknown" }, supported())).toEqual({ status: "waiting", baseline: null });
  });

  it("does not count a client that connected before the step opened", () => {
    const waiting: Connection = { status: "waiting", baseline: 100 };
    expect(nextConnection(waiting, supported(100, "old"))).toEqual(waiting);
    expect(nextConnection(waiting, supported(99))).toEqual(waiting);
    expect(nextConnection(waiting, supported())).toEqual(waiting);
  });

  it("counts a client that connected after, with the name it gave", () => {
    expect(nextConnection({ status: "waiting", baseline: 100 }, supported(101, "claude-code"))).toEqual({ status: "connected", client: "claude-code" });
    expect(nextConnection({ status: "waiting", baseline: null }, supported(5))).toEqual({ status: "connected" });
  });

  it("stays connected", () => {
    const done: Connection = { status: "connected", client: "x" };
    expect(nextConnection(done, supported())).toBe(done);
    expect(nextConnection(done, { supported: false })).toBe(done);
  });

  it("claims nothing when the server does not report it", () => {
    expect(nextConnection({ status: "unknown" }, { supported: false })).toEqual({ status: "unsupported", baseline: null });
    expect(nextConnection({ status: "waiting", baseline: 1 }, { supported: false })).toEqual({ status: "unsupported", baseline: 1 });
  });

  it("does not miss a client that connected while the server could not say", () => {
    expect(nextConnection({ status: "unsupported", baseline: null }, { supported: true, lastAt: 5 }).status).toBe("connected");
    expect(nextConnection({ status: "unsupported", baseline: 4 }, { supported: true, lastAt: 5 }).status).toBe("connected");
    expect(nextConnection({ status: "unsupported", baseline: 5 }, { supported: true, lastAt: 5 })).toEqual({ status: "waiting", baseline: 5 });
  });
});
