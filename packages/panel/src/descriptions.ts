/** What a tile can show; a manifest is another party's text, so it is bounded. */
const DESCRIPTION_MAX = 300;
/** `en`, `es`, `pt-BR`: the shape of a locale a manifest may key a sentence by. */
const LOCALE_KEY = /^[a-z]{2}(-[A-Z]{2})?$/;

/**
 * `pontix.descriptions` as read from another party's manifest or output.
 *
 * Entries that are not a locale-keyed, non-empty string are dropped one by one
 * rather than rejecting the lot, and `undefined` means nothing usable remained.
 */
export function readDescriptions(value: unknown): Readonly<Record<string, string>> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const kept: Record<string, string> = {};
  for (const [locale, text] of Object.entries(value)) {
    if (!LOCALE_KEY.test(locale) || typeof text !== "string") continue;
    const trimmed = text.trim().slice(0, DESCRIPTION_MAX);
    if (trimmed !== "") kept[locale] = trimmed;
  }
  return Object.keys(kept).length === 0 ? undefined : kept;
}
