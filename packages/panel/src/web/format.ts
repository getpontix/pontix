import { format as fmt, type Locale, type Strings } from "./i18n.js";
import type { PanelModule } from "./contract.js";

/**
 * Turning values into the markup and words a pane shows.
 *
 * Everything here is a pure function of its arguments. That is not a style
 * preference: these ran for months inside a template literal, where a stray
 * brace was a page that served no JavaScript at all and a backslash was eaten
 * on its way to the browser — both with `tsc` reporting nothing, because a
 * string is a string. Out here they are code, and they are checked.
 */

/** For text going into markup. */
export function esc(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

/**
 * A connector's mark: its real artwork when the panel has been given some, and
 * its lettering when it has not.
 *
 * The artwork is served by this panel out of a directory, never drawn here and
 * never committed to this repository — see src/icons.ts.
 */
export function mark(
  id: string,
  name: string,
  brand: Readonly<Record<string, string>> | undefined,
  icons: readonly string[],
): string {
  if (icons.indexOf(id) !== -1) {
    return `<img class="tile art" src="/icons/${encodeURIComponent(id)}" alt="" width="32" height="32">`;
  }
  return monogram(id, name, brand);
}

/**
 * A connector's lettering, in its own colours when they were sampled.
 *
 * For MasMovil this is not an approximation of the logo — the logo IS
 * lettering: black "MM" on #ffe200, both sampled from the asset. Lupa sets
 * "lupa" in white across two tilted colour blocks, which does not survive a
 * 2rem square, so it keeps its initial in its own measured blue.
 *
 * A connector with no sampled asset gets a hue derived from its id, which is
 * visibly a generated tint and claims to be nobody's brand colour. That is the
 * whole rule: sampled or generated, never traced from memory.
 */
export function monogram(
  id: string,
  name: string,
  brand: Readonly<Record<string, string>> | undefined,
): string {
  const colours = brand ?? {};
  let tint = colours["tint"];
  if (tint === undefined || tint === "") {
    let hash = 0;
    for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) % 360;
    tint = `hsl(${186 + (hash % 60) - 30} 92% 56%)`;
  }
  const ink = colours["ink"];
  const second = colours["tint2"];
  const letters = colours["mark"] ?? String(name || id).trim().charAt(0).toLowerCase();
  const style =
    `--tint:${tint}` +
    (ink === undefined ? "" : `;--ink-on-tint:${ink}`) +
    (second === undefined ? "" : `;--tint-2:${second}`);
  const kind = second !== undefined ? " blocks" : ink !== undefined ? " solid" : "";
  return (
    `<span class="tile${kind}${letters.length > 1 ? " tight" : ""}" style="${style}"` +
    ` aria-hidden="true">${esc(letters)}</span>`
  );
}

/** How long ago, in the reader's language. */
export function ago(ms: number, t: Strings): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return fmt(t.agoSeconds, { n: seconds });
  if (seconds < 3600) return fmt(t.agoMinutes, { n: Math.round(seconds / 60) });
  if (seconds < 86400) return fmt(t.agoHours, { n: Math.round(seconds / 3600) });
  return fmt(t.agoDays, { n: Math.floor(seconds / 86400) });
}

/** A size as a person reads it: 1.5 MiB, 340 KiB, 12 B. Binary units, one decimal at most. */
export function bytes(count: number): string {
  if (!Number.isFinite(count) || count < 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"] as const;
  let value = count;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text = unit === 0 || value >= 100 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, "");
  return `${text} ${units[unit]}`;
}

/** A moment as `YYYY-MM-DD HH:MM` in UTC: the same in every language and time zone, so it can be compared across screens. */
export function stamp(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 16).replace("T", " ");
}

/** One tool, as the modules pane needs to describe it. */
export interface DescribableTool {
  readonly description: string;
  readonly descriptions?: Readonly<Record<string, string>>;
}

/**
 * What a tool does, in the reader's language when the adapter wrote it.
 *
 * Falls back to the model-facing English rather than showing nothing: a
 * sentence in the wrong language beats a blank cell, and the panel has no
 * business inventing a translation for somebody else's tool.
 */
export function describes(tool: DescribableTool, locale: Locale): string {
  return tool.descriptions?.[locale] ?? tool.description ?? "";
}

/** An adapter's first sentence, which is what it wrote as a summary. */
export function summarise(text: string): string {
  const whole = String(text || "");
  const stop = whole.indexOf(". ");
  const first = stop === -1 ? whole : whole.slice(0, stop + 1);
  return first.length > 130 ? `${first.slice(0, 127)}…` : first;
}

/** The lamp and words beside a connector's name. */
export function statusOf(module: PanelModule, t: Strings): { text: string; cls: string } {
  if (!module.enabled) return { text: t.stateOff, cls: "dark" };
  if (!module.configured) return { text: t.stateNeedsCredentials, cls: "dark" };
  return { text: t.stateEnabled, cls: "live" };
}

/**
 * A category's name, or the slug when the dictionary has never heard of it.
 *
 * The dictionary covers every member of `AdapterCategory`, but the value
 * arrives over HTTP as a plain string. A category this panel does not know is a
 * newer pontix than this panel — which must read as its slug, not as a blank.
 */
export function categoryLabel(t: Strings, key: string): string {
  return (t.categories as Readonly<Record<string, string>>)[key] ?? key;
}

/** A source kind's name in the panel's language, or the raw value when unknown. */
export function sourceKindLabel(t: Strings, kind: string): string {
  return (t.sourceKinds as Readonly<Record<string, string>>)[kind] ?? kind;
}

/** What a connection test answered, as the page receives it. */
export interface Verdict {
  readonly code?: string;
  readonly stage?: "credentials" | "login";
}

/**
 * A failed connection test, said in words.
 *
 * The stage decides before the code does, and it has to. `AuthSession` reports
 * a login the service refused as `auth_required` — correct from inside a
 * running server, where somebody has to act and retrying is pointless. Read
 * literally it tells whoever has just typed a password that their password is
 * *missing*, which is both wrong and the opposite of useful: one means fill a
 * field in, the other means the field is filled in wrongly.
 */
export function checkVerdict(result: Verdict, t: Strings): string {
  if (result.stage === "login" && (result.code === "auth_required" || result.code === "auth_failed")) {
    return t.checkWhy.auth_failed;
  }
  const known = t.checkWhy as Readonly<Record<string, string>>;
  return (result.code === undefined ? undefined : known[result.code]) ?? t.checkWhy.other;
}

/** A stretch of a login's text: plain, or a link the operator may follow. */
export interface TextPart {
  readonly text: string;
  readonly href?: string;
}

/**
 * Splits a connector's own words into text and http(s) links.
 *
 * The notice a login prints names a page the operator has to visit, and a
 * clickable address beats copying one. Only `http` and `https` become links,
 * and the caller builds them with DOM APIs, so nothing here is markup.
 */
export function linkParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    // Sentence punctuation after an address belongs to the sentence.
    const url = match[0].replace(/[.,;:!?)\]]+$/, "");
    const at = match.index ?? 0;
    if (at > last) parts.push({ text: text.slice(last, at) });
    parts.push({ text: url, href: url });
    last = at + url.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

/**
 * What to tell the operator when the module layer refused an install or a
 * rollback: the sentence for its code, or the generic one for a code this page
 * does not know (a newer server than the page).
 */
export function layerRefusalText(t: Strings, code: string | undefined, fallback?: string): string {
  const known = code === undefined ? undefined : Object.hasOwn(t.layerRefusals, code) ? t.layerRefusals[code] : undefined;
  return known ?? fallback ?? t.layerRefusals["other"] ?? "";
}
