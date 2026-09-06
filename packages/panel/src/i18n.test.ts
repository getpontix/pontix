import { describe, expect, it } from "vitest";
import { format, LOCALES, resolveLocale, STRINGS, type Strings } from "./i18n.js";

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
});

describe("choosing a language", () => {
  it("takes the browser's language when it is one we speak", () => {
    expect(resolveLocale("es-ES")).toBe("es");
    expect(resolveLocale("es")).toBe("es");
    expect(resolveLocale("en-GB")).toBe("en");
  });

  it("falls back to English rather than to nothing", () => {
    for (const tag of [undefined, "", "de-DE", "ja", "zz"]) {
      expect(resolveLocale(tag), String(tag)).toBe("en");
    }
  });
});
