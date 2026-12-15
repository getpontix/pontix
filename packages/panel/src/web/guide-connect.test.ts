import { describe, expect, it } from "vitest";
import { connectionMarkup, connectionText, exampleId, exampleMarkup, step2Markup } from "./guide-connect.js";
import type { Connection } from "./guide.js";
import { emptyState, type AppState } from "./state.js";
import { connectPanel } from "./views/connect.js";

const TOKEN = "t0ken-abcdef0123456789";

function state(connection: Connection, over: Partial<AppState> = {}): AppState {
  const base = emptyState("en");
  return {
    ...base,
    connect: { available: true, url: "http://localhost:7800/mcp", token: TOKEN },
    guide: { ...base.guide, active: true, step: 2, connection },
    ...over,
  };
}

describe("step 2", () => {
  it("has the step number, a heading, the status line and the shared Connect panel", () => {
    const base = state({ status: "waiting", baseline: null });
    const html = step2Markup(base);
    expect(html).toContain("Step 2 of 2");
    expect(html).toMatch(/<h2 id="guide-step-title" tabindex="-1">Connect your AI<\/h2>/);
    expect(html).toContain("Waiting for your AI to connect…");
    // Not a copy: exactly what the Connect view draws.
    expect(html).toContain(connectPanel(base));
  });

  it("offers Finish whether or not anything connected", () => {
    for (const connection of [{ status: "unknown" }, { status: "waiting", baseline: 1 }, { status: "connected" }, { status: "unsupported", baseline: null }] as const) {
      expect(step2Markup(state(connection))).toContain("data-guide-finish");
    }
    expect(step2Markup(state({ status: "unknown" }))).toContain("data-guide-back");
  });

  it("does not show the token while hidden, and puts the keychain note beside the command", () => {
    const html = step2Markup(state({ status: "unknown" }, { platform: "macos", client: "claude-code" }));
    expect(html).not.toContain(TOKEN);
    expect(html).toContain("password data for new item");
    expect(html).toContain("type /mcp in Claude Code");
  });

  it("is in Spanish", () => {
    const html = step2Markup(state({ status: "waiting", baseline: null }, { locale: "es" }));
    expect(html).toContain("Paso 2 de 2");
    expect(html).toContain("Conecta tu IA");
    expect(html).toContain("Esperando a que tu IA se conecte…");
    expect(html).toContain("Terminar");
    expect(html).toContain("Atrás");
  });
});

describe("the status line", () => {
  it("says waiting until something connects, with a hint that it changes by itself", () => {
    const html = connectionMarkup(state({ status: "waiting", baseline: 3 }));
    expect(html).toContain("Waiting for your AI to connect…");
    expect(html).toContain("You can finish at any time");
  });

  it("is the same line before and after the baseline is read, so it does not redraw for it", () => {
    expect(connectionMarkup(state({ status: "unknown" }))).toBe(connectionMarkup(state({ status: "waiting", baseline: null })));
  });

  it("says Connected, and quotes the client's name as its own claim", () => {
    expect(connectionText(state({ status: "connected" }))).toBe("Connected");
    expect(connectionText(state({ status: "connected", client: "claude-code" }))).toBe("Connected (it calls itself “claude-code”)");
    expect(connectionText(state({ status: "connected", client: "claude-code" }, { locale: "es" }))).toBe("Conectado (se llama a sí mismo «claude-code»)");
  });

  it("escapes a client name that is markup", () => {
    const html = connectionMarkup(state({ status: "connected", client: '<img src=x onerror=alert(1)>"' }));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;&quot;");
  });

  it("claims neither waiting nor connected for a server that cannot say", () => {
    const html = connectionMarkup(state({ status: "unsupported", baseline: null }));
    expect(html).toContain("cannot tell you when your AI connects");
    expect(html).not.toContain("Waiting");
    expect(html).not.toContain("Connected");
  });
});

describe("the example prompt", () => {
  it("is not shown until something connected", () => {
    expect(exampleMarkup(state({ status: "waiting", baseline: null }))).toBe("");
    expect(exampleMarkup(state({ status: "unsupported", baseline: null }))).toBe("");
  });

  it("fits a connector that is installed and on", () => {
    const modules = [{ id: "renfe", enabled: true }] as unknown as AppState["modules"];
    expect(exampleId({ modules })).toBe("renfe");
    expect(exampleMarkup(state({ status: "connected" }, { modules }))).toContain("Which trains go from Madrid to Seville tomorrow morning?");
  });

  it("ignores a connector that is installed but off, and falls back to a general one", () => {
    const modules = [{ id: "fuel", enabled: false }] as unknown as AppState["modules"];
    expect(exampleId({ modules })).toBeNull();
    expect(exampleMarkup(state({ status: "connected" }, { modules }))).toContain("What can you do with Pontix?");
  });

  it("is in Spanish too", () => {
    expect(exampleMarkup(state({ status: "connected" }, { locale: "es" }))).toContain("¿Qué puedes hacer con Pontix?");
  });
});
