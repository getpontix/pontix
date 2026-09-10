import { LOCALES, type Locale } from "./i18n.js";

const REMEMBERED = "conduit.locale";

/**
 * Which language the panel speaks.
 *
 * The reader's own choice first, then the browser's preference list, then
 * English. Takes both as arguments rather than reading them: a language
 * decision is worth a test, and `navigator` and `localStorage` are not
 * available in one.
 */
export function pickLocale(stored: string | null, tags: readonly string[]): Locale {
  const remembered = stored === null ? undefined : asLocale(stored);
  if (remembered !== undefined) return remembered;

  for (const tag of tags) {
    // Matched on the primary subtag: somebody asking for es-419 wants Spanish,
    // and there is no version of this panel that has es-419 and not es.
    const base = String(tag).toLowerCase().split("-")[0];
    const spoken = base === undefined ? undefined : asLocale(base);
    if (spoken !== undefined) return spoken;
  }
  return "en";
}

/** A language tag this panel speaks, or undefined. */
export function asLocale(value: string): Locale | undefined {
  return LOCALES.find((locale) => locale === value);
}

/** What the reader last chose, or null. Absent in a private window. */
export function readStoredLocale(): string | null {
  try {
    return window.localStorage.getItem(REMEMBERED);
  } catch {
    return null;
  }
}

/** Remembers the choice, and carries on when the browser refuses to. */
export function storeLocale(locale: Locale): void {
  try {
    window.localStorage.setItem(REMEMBERED, locale);
  } catch {
    /* private window: the choice lasts this session and no longer */
  }
}

/** The browser's preference list, most wanted first. */
export function browserLanguages(): readonly string[] {
  const tags = navigator.languages;
  if (tags !== undefined && tags.length > 0) return tags;
  return [navigator.language || "en"];
}
