import { describe, expect, it } from "vitest";
import type { PontixUpdateAnswer } from "../contract.js";
import { LOCALES } from "../i18n.js";
import { emptyState, type AppState } from "../state.js";
import { notesMarkup, safeLink, updateBarMarkup, updateDialogMarkup, updateSteps, updateVisible } from "./pontix-update.js";

function answer(overrides: Partial<PontixUpdateAnswer> = {}): PontixUpdateAnswer {
  return {
    enabled: true,
    install: "docker",
    state: "available",
    key: "@pontix/panel@0.6.0",
    releases: [
      {
        package: "@pontix/panel",
        version: "0.6.0",
        url: "https://github.com/getpontix/pontix/releases/tag/x",
        publishedAt: null,
        notes: "### Features\n\n* **panel:** a thing ([abc](https://github.com/getpontix/pontix/commit/abc))",
      },
    ],
    ...overrides,
  };
}

function stateWith(pontix: PontixUpdateAnswer | null, locale: "en" | "es" = "en"): AppState {
  return { ...emptyState(locale), pontix };
}

describe("release notes", () => {
  it("renders headings, lists, bold and repository links", () => {
    const html = notesMarkup("### Features\n* **panel:** [fix](https://github.com/getpontix/pontix/pull/1)\n\ntext");
    expect(html).toBe(
      '<h4>Features</h4><ul><li><strong>panel:</strong> <a href="https://github.com/getpontix/pontix/pull/1" target="_blank" rel="noreferrer noopener">fix</a></li></ul><p>text</p>',
    );
  });

  it("shows markup as text, never as elements", () => {
    const html = notesMarkup('<script>alert(1)</script>\n* <img src=x onerror=alert(1)>\n# "><b>');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("does not link anything outside this repository", () => {
    for (const url of ["https://evil.test/x", "javascript:alert(1)", "http://github.com/getpontix/pontix/x", "https://github.com/getpontix/pontix-evil"]) {
      expect(safeLink(url)).toBeNull();
      expect(notesMarkup(`[click](${url})`)).not.toContain("<a ");
    }
    expect(safeLink('https://github.com/getpontix/pontix/x"onmouseover="y')).toBeNull();
  });
});

describe("the update bar and dialog", () => {
  it("shows only when an update is available and not dismissed", () => {
    expect(updateVisible(stateWith(answer()), null)).toBe(true);
    expect(updateVisible(stateWith(answer()), "@pontix/panel@0.6.0")).toBe(false);
    expect(updateVisible(stateWith(answer()), "@pontix/panel@0.5.9")).toBe(true);
    expect(updateVisible(stateWith(answer({ state: "current", key: null, releases: [] })), null)).toBe(false);
    expect(updateVisible(stateWith(answer({ state: "unknown" })), null)).toBe(false);
    expect(updateVisible(stateWith(answer({ enabled: false })), null)).toBe(false);
    expect(updateVisible(stateWith(null), null)).toBe(false);
    expect(updateBarMarkup(stateWith(null), null)).toBe("");
  });

  it("says it in both languages", () => {
    expect(updateBarMarkup(stateWith(answer(), "en"), null)).toContain("A new version of Pontix is available");
    expect(updateBarMarkup(stateWith(answer(), "es"), null)).toContain("Hay una nueva versión de Pontix");
    expect(updateBarMarkup(stateWith(answer(), "es"), null)).toContain("Novedades");
    for (const locale of LOCALES) expect(updateDialogMarkup({ ...stateWith(answer()), locale })).toContain("pontixUpdateTitle");
  });

  it("gives the steps for how it is installed", () => {
    expect(updateSteps("docker")).toBe("docker compose pull && docker compose up -d");
    expect(updateSteps("source")).toBe("git pull && pnpm install && pnpm -r build");
    expect(updateDialogMarkup(stateWith(answer({ install: "docker" })))).toContain("pinned digest");
    const source = updateDialogMarkup(stateWith(answer({ install: "source" })));
    expect(source).toContain("pnpm -r build");
    expect(source).not.toContain("pinned digest");
  });

  it("labels the notes in the active language", () => {
    expect(updateDialogMarkup(stateWith(answer()))).toContain("Release notes");
    expect(updateDialogMarkup(stateWith(answer(), "es"))).toContain("Notas de la versión (en inglés)");
  });

  it("keeps a release with no notes as its title and a placeholder", () => {
    const empty = answer({ releases: [{ package: "@pontix/cli", version: "0.12.1", url: null, publishedAt: null, notes: "" }] });
    const html = updateDialogMarkup(stateWith(empty));
    expect(html).toContain("@pontix/cli 0.12.1");
    expect(html).toContain("No release notes.");
  });

  it("escapes what a release carries into the dialog", () => {
    const evil = answer({
      releases: [{ package: "@pontix/panel", version: "0.6.0", url: "https://evil.test/<x>", publishedAt: null, notes: "<img src=x onerror=1>" }],
    });
    const html = updateDialogMarkup(stateWith(evil));
    expect(html).not.toContain("<img");
    expect(html).not.toContain("evil.test");
  });
});
