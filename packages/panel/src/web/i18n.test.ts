import { ADAPTER_CATEGORIES } from "@pontix/cli/dist/adapter-contract.js";
import { describe, expect, it } from "vitest";
import { format, LOCALES, STRINGS, type Strings } from "./i18n.js";

/** Every leaf string in a table, as dotted paths. */
function paths(value: unknown, prefix = ""): string[] {
  if (typeof value === "string") return [prefix];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) =>
    paths(inner, prefix === "" ? key : `${prefix}.${key}`),
  );
}

function read(strings: Strings, path: string): string {
  return path.split(".").reduce<unknown>((value, key) => (value as Record<string, unknown>)[key], strings) as string;
}

describe("substituting placeholders", () => {
  it("replaces every named placeholder", () => {
    expect(format("{a} of {b} enabled", { a: 2, b: 5 })).toBe("2 of 5 enabled");
    expect(format("hace {n}min", { n: 12 })).toBe("hace 12min");
  });

  it("lets a translation reorder them", () => {
    // The reason placeholders are named: word order differs between languages,
    // and positional slots would force the translation to follow English.
    expect(format("{a} of {b}", { a: "2", b: "5" })).toBe("2 of 5");
    expect(format("{b} — {a}", { a: "2", b: "5" })).toBe("5 — 2");
  });

  it("survives a value that was never supplied", () => {
    expect(format("{a} of {b}", { a: 1 })).toBe("1 of ");
  });

  it("leaves text with no placeholders alone", () => {
    expect(format("Módulos", {})).toBe("Módulos");
  });
});

describe("the string tables", () => {
  it("says the same things in every language", () => {
    // TypeScript already refuses a missing key. This catches the other half: a
    // key present but empty, which typechecks and renders as a blank label.
    const reference = paths(STRINGS.en).sort();

    for (const locale of LOCALES) {
      expect(paths(STRINGS[locale]).sort(), locale).toEqual(reference);
      for (const path of reference) {
        expect(read(STRINGS[locale], path).trim(), `${locale}.${path}`).not.toBe("");
      }
    }
  });

  it("labels every category a connector may declare, in every language", () => {
    // `Strings.categories` is typed by hand, so a category added to core compiles here
    // without a label and the chip would show its raw slug. The contract's list is the
    // one core's type is checked against, which makes it the right thing to compare with.
    for (const locale of LOCALES) {
      expect(Object.keys(STRINGS[locale].categories).sort(), locale).toEqual([...ADAPTER_CATEGORIES].sort());
    }
    expect(STRINGS.en.categories.infrastructure).toBe("infrastructure");
    expect(STRINGS.es.categories.infrastructure).toBe("infraestructura");
    expect(STRINGS.es.categories.search).toBe("búsqueda");
    expect(STRINGS.es.categories.productivity).toBe("productividad");
  });

  it("uses the same placeholders in every language", () => {
    // A translation that drops `{n}` loses the number silently; one that invents
    // `{count}` renders the braces. Both typecheck.
    const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join(",");

    for (const path of paths(STRINGS.en)) {
      const expected = placeholders(read(STRINGS.en, path));
      for (const locale of LOCALES) {
        expect(placeholders(read(STRINGS[locale], path)), `${locale}.${path}`).toBe(expected);
      }
    }
  });

  it("never talks about an image's version of a connector: none ships in the image", () => {
    // The module layer's texts and the refusals of an install, update or going back.
    const about = (path: string) => path.startsWith("layer") || path.startsWith("rollback") || path.startsWith("uninstall");
    const image = /\bimage\b|\bimagen\b/i;
    // Core is the one thing the image still carries, so its refusals may name it.
    const core = new Set(["core_incompatible", "dependency_changed", "deps_manifest_missing", "dependency_native"]);

    for (const locale of LOCALES) {
      for (const path of paths(STRINGS[locale])) {
        const refusal = path.startsWith("layerRefusals.") && !core.has(path.slice("layerRefusals.".length));
        if (about(path) && !path.startsWith("layerRefusals.")) {
          expect(read(STRINGS[locale], path), `${locale}.${path}`).not.toMatch(image);
        } else if (refusal) {
          expect(read(STRINGS[locale], path), `${locale}.${path}`).not.toMatch(image);
        }
      }
    }
  });

  it("words the way back as a link naming both versions, in every language", () => {
    for (const locale of LOCALES) {
      expect(STRINGS[locale].rollbackLink, locale).toMatch(/\{a\}/);
      expect(STRINGS[locale].rollbackLink, locale).toMatch(/\{b\}/);
    }
    expect(STRINGS.en.rollbackLink).toBe("Trouble with v{a}? Go back to v{b}");
    expect(STRINGS.es.rollbackLink).toBe("¿Problemas con la v{a}? Volver a la v{b}");
  });

  it("has no refusal for an image copy, and has the ones going back can raise", () => {
    for (const locale of LOCALES) {
      const refusals = STRINGS[locale].layerRefusals;
      expect(refusals, locale).not.toHaveProperty("has_image_copy");
      expect(refusals, locale).toHaveProperty("no_previous");
      expect(refusals, locale).toHaveProperty("busy");
    }
  });
});
