import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID, PAGE_SIZE } from "./ids.js";
import type { OfferDetail, OfferLocation, OfferSummary, RemoteMode, Salary, SearchPage } from "./shapes.js";
import { collapseWhitespace, decodeEntities, htmlToText, redactContacts } from "./text.js";
import { parseOfferUrl } from "./urls.js";

/**
 * Reads the site's server-rendered HTML with patterns, because no HTML library is in the repo and the pages are
 * regular: a results page is a run of `<div class="p-3 border rounded mb-3 ...">` cards, and an offer page embeds
 * its data as schema.org `JobPosting` JSON-LD.
 *
 * Nothing is eval'd. One bad card never takes the page down: what a card lacks is undefined, and a card with no
 * usable id or offer URL is skipped. A page with no recognisable results at all is `upstream_changed`, rather than
 * an answer with less in it than the page holds.
 */

const changed = (what: string): PontixError =>
  new PontixError("upstream_changed", `Tecnoempleo's page no longer has ${what}, so it cannot be read reliably. The site probably changed; report this.`, { adapterId: ADAPTER_ID });

const nonEmpty = (value: string | undefined): string | undefined => (value === undefined || value === "" ? undefined : value);

/** `dd/mm/yyyy` as `yyyy-mm-dd`, or undefined when it is not a real date. */
export function isoDate(text: string): string | undefined {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text.trim());
  if (match === null) return undefined;
  const [, day, month, year] = match as unknown as [string, string, string, string];
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const real = date.getUTCFullYear() === Number(year) && date.getUTCMonth() === Number(month) - 1 && date.getUTCDate() === Number(day);
  return real ? `${year}-${month}-${day}` : undefined;
}

/** The remote mode a card's place text says plainly, or undefined (a bare city does not say it). */
export function remoteModeOf(text: string | undefined): RemoteMode | undefined {
  if (text === undefined) return undefined;
  if (/remot/i.test(text)) return "remote";
  if (/h[ií]brid/i.test(text)) return "hybrid";
  if (/presencial/i.test(text)) return "onsite";
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Results page
// ---------------------------------------------------------------------------------------------------------------

const CARD_START = /<div\b[^>]*\bclass="[^"]*\bp-3 border rounded mb-3\b[^"]*"[^>]*>/g;

/** The HTML of each card: from its opening tag to the next card's, or for the last one to the end of its right-hand column. */
function cardChunks(html: string): string[] {
  const starts = [...html.matchAll(CARD_START)].map((match) => match.index);
  return starts.map((start, i) => {
    const next = starts[i + 1];
    const chunk = html.slice(start, next ?? html.length);
    if (next !== undefined) return chunk;
    // The last card is followed by the counter, the pagination and the footer: stop at the end of its right-hand column.
    const column = /text-right[^"]*"[^>]*>[\s\S]*?<\/div>/.exec(chunk);
    return column === null ? chunk : chunk.slice(0, column.index + column[0].length);
  });
}

function parseCard(chunk: string): OfferSummary | undefined {
  const heading = /<h3\b[^>]*>([\s\S]*?)<\/h3>/.exec(chunk);
  const headingHtml = heading?.[1] ?? "";
  const link = /<a\b[^>]*\bhref="([^"]*)"[^>]*>/.exec(headingHtml) ?? /<a\b[^>]*\bhref="([^"]*)"[^>]*>/.exec(chunk);
  const onclick = /location\.href='([^']*)'/.exec(chunk);
  const ref = [link?.[1], onclick?.[1]].map((href) => (href === undefined ? undefined : parseOfferUrl(decodeEntities(href)))).find((found) => found !== undefined);
  if (ref === undefined) return undefined;

  const titleAttr = /<a\b[^>]*\btitle="([^"]*)"/.exec(headingHtml)?.[1];
  const title = nonEmpty(titleAttr === undefined ? htmlToText(headingHtml) : collapseWhitespace(decodeEntities(titleAttr)));

  const afterHeading = heading === null ? chunk : chunk.slice(heading.index + heading[0].length);
  const company = nonEmpty(htmlToText(/<a\b[^>]*\btitle="Ofertas de Empleo [^"]*"[^>]*>([\s\S]*?)<\/a>/.exec(afterHeading)?.[1] ?? ""));

  // `<b>Madrid</b> (Híbrido) - 18/12/2026`, `<b>100% remoto</b> - 21/12/2026`
  const place = /d-block d-lg-none[^"]*"[^>]*>\s*<b>([\s\S]*?)<\/b>\s*(?:\(([^)]*)\))?\s*-?\s*(\d{2}\/\d{2}\/\d{4})?/.exec(chunk);
  const rightColumn = /text-right[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(chunk)?.[1] ?? "";
  const rightPlace = /<br\s*\/?>\s*<br\s*\/?>\s*<b>([\s\S]*?)<\/b>\s*(?:\(([^)]*)\))?\s*<br\s*\/?>([^<]*)/.exec(rightColumn);
  const workplace = nonEmpty(htmlToText(place?.[1] ?? rightPlace?.[1] ?? ""));
  const modeText = nonEmpty(htmlToText(place?.[2] ?? rightPlace?.[2] ?? ""));
  const date = place?.[3] ?? /(\d{2}\/\d{2}\/\d{4})/.exec(rightColumn)?.[1];

  const description = /<span\b[^>]*\bhidden-md-down[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(chunk)?.[1] ?? "";
  const firstBadge = description.search(/<span\b[^>]*\bbadge\b/);
  const snippet = nonEmpty(redactContacts(htmlToText(firstBadge === -1 ? description : description.slice(0, firstBadge))));
  const skills = [...description.matchAll(/<span\b[^>]*\bbadge\b[^>]*>([\s\S]*?)<\/span>/g)].map((match) => htmlToText(match[1] ?? "")).filter((skill) => skill !== "");

  return {
    id: ref.id,
    url: ref.url,
    title,
    company,
    workplace,
    remoteMode: remoteModeOf(modeText) ?? remoteModeOf(workplace),
    postedAt: date === undefined ? undefined : isoDate(date),
    updated: />\s*Actualizada\s*</.test(chunk),
    skills,
    snippet,
    role: nonEmpty(htmlToText(rightPlace?.[3] ?? "")),
  };
}

/** The number a results heading starts with (`56 Ofertas Trabajo de react ...`), or undefined when there is no such heading or it carries no number. */
function headingCount(html: string): number | undefined {
  const heading = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1];
  if (heading === undefined) return undefined;
  const text = htmlToText(heading);
  if (!/ofertas?\s+(?:de\s+)?(?:trabajo|empleo)/i.test(text)) return undefined;
  const count = /^(\d[\d.]*)/.exec(text)?.[1];
  return count === undefined ? undefined : Number(count.replace(/\./g, ""));
}

/** The active page of the pagination, and whether a link to the next one exists. */
function hasNextPage(html: string): boolean {
  const nav = /<nav\b[^>]*aria-label=["']pagination["'][^>]*>([\s\S]*?)<\/nav>/i.exec(html)?.[1];
  if (nav === undefined) return false;
  const active = /<li\b[^>]*\bactive\b[^>]*>\s*<a\b[^>]*>\s*(\d+)\s*<\/a>/i.exec(nav)?.[1];
  const current = active === undefined ? 1 : Number(active);
  const hrefs = [...nav.matchAll(/\bhref=['"]([^'"]*)['"]/g)].map((match) => decodeEntities(match[1] ?? ""));
  return hrefs.some((href) => new RegExp(`[?&]pagina=${current + 1}(?:&|$)`).test(href));
}

/**
 * The offers of one results page and whether another page follows. `page` is the page that was requested.
 *
 * A page with no cards is an honest empty result only in two cases: the page says so explicitly (its heading counts
 * zero offers, or the site's "no results" sentence is there), or it counts offers but the requested page is past
 * the last one (`PAGE_SIZE` per page). Anything else, a heading without a number included, is `upstream_changed`.
 */
export function parseSearchPage(html: string, page = 1): SearchPage {
  const chunks = cardChunks(html);
  if (chunks.length === 0) {
    const count = headingCount(html);
    const saysEmpty = /no se han encontrado|no hemos encontrado|sin resultados/i.test(html);
    if (count === 0 || saysEmpty) return { offers: [], hasNextPage: false };
    if (count !== undefined && page > Math.ceil(count / PAGE_SIZE)) return { offers: [], hasNextPage: false };
    if (count !== undefined) throw changed("the offer cards its heading counts");
    throw changed("a results list (no offer cards and no explicit zero count)");
  }
  const offers = chunks.map(parseCard).filter((offer): offer is OfferSummary => offer !== undefined);
  if (offers.length === 0) throw changed("an id and link on its offer cards");
  return { offers, hasNextPage: hasNextPage(html) };
}

// ---------------------------------------------------------------------------------------------------------------
// Offer page
// ---------------------------------------------------------------------------------------------------------------

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);
const num = (value: unknown): number | undefined => {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

const LD_JSON = /<script\b[^>]*\btype=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

/** JSON that tolerates the raw tabs and newlines some sites leave inside strings: tried as written first, then with control characters turned into spaces. */
function lenientJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return JSON.parse(text.replace(/[\u0000-\u001f]/g, " "));
  }
}

/** The page's `JobPosting` object: the one JSON-LD script whose type says so, whether it stands alone, in an array or in a `@graph`. */
export function readJobPosting(html: string): Json {
  for (const match of html.matchAll(LD_JSON)) {
    let data: unknown;
    try {
      data = lenientJson(match[1] ?? "");
    } catch {
      continue;
    }
    const candidates = Array.isArray(data) ? data : isObject(data) && Array.isArray(data["@graph"]) ? data["@graph"] : [data];
    for (const candidate of candidates) {
      if (!isObject(candidate)) continue;
      const type = candidate["@type"];
      if (type === "JobPosting" || (Array.isArray(type) && type.includes("JobPosting"))) return candidate;
    }
  }
  throw changed("its JobPosting data (the application/ld+json script)");
}

function location(posting: Json): OfferLocation | undefined {
  const place = Array.isArray(posting["jobLocation"]) ? posting["jobLocation"][0] : posting["jobLocation"];
  const address = isObject(place) ? place["address"] : undefined;
  if (!isObject(address)) return undefined;
  const parts = { locality: str(address["addressLocality"]), region: str(address["addressRegion"]), country: str(address["addressCountry"]) };
  return parts.locality === undefined && parts.region === undefined && parts.country === undefined ? undefined : parts;
}

function applicantRequirements(value: unknown): string[] {
  const entries = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return entries.map((entry) => (isObject(entry) ? str(entry["name"]) : str(entry))).filter((name): name is string => name !== undefined);
}

function salary(value: unknown): Salary | undefined {
  if (!isObject(value)) return undefined;
  const amount = value["value"];
  const range = isObject(amount) ? amount : undefined;
  const result: Salary = {
    currency: str(value["currency"]),
    min: num(range?.["minValue"]),
    max: num(range?.["maxValue"]),
    value: range === undefined ? num(amount) : num(range["value"]),
    unit: str(range?.["unitText"]),
  };
  return Object.values(result).every((field) => field === undefined) ? undefined : result;
}

const UNSTYLED_LIST = /<ul\b[^>]*\blist-unstyled\b[^>]*>([\s\S]*?)<\/ul>/g;
const FACT_LABEL = /<span\b[^>]*\bpx-2\b[^>]*>([\s\S]*?)<\/span>/;
/** A skill: a button linking to the skill's offers, or a plain highlighted span for a skill the site has no page for. */
const SKILL = /<button\b[^>]*>([\s\S]*?)<\/button>|<span\b[^>]*\bbg-primary-soft\b[^>]*>([\s\S]*?)<\/span>/g;

/**
 * The page's facts list: label to value (`Experiencia` to `Más de 5 años`), and the skills of its unlabelled item.
 * The facts list is the first `list-unstyled` list with a labelled item: the site's header menu is an unstyled list too, and comes first.
 */
function facts(html: string): { byLabel: Map<string, string>; skills: string[] } {
  const byLabel = new Map<string, string>();
  const skills: string[] = [];
  const list = [...html.matchAll(UNSTYLED_LIST)].map((match) => match[1] ?? "").find((items) => FACT_LABEL.test(items));
  if (list === undefined) return { byLabel, skills };
  for (const item of list.split(/<li\b/).slice(1)) {
    const label = FACT_LABEL.exec(item)?.[1];
    if (label === undefined) {
      // A highlighted span carries the advertiser's own text, sometimes with a trailing period; a button names a skill page and is kept as is.
      skills.push(...[...item.matchAll(SKILL)].map((match) => (match[1] === undefined ? htmlToText(match[2] ?? "").replace(/\.$/, "") : htmlToText(match[1]))).filter((text) => text !== ""));
      continue;
    }
    const value = /<span\b[^>]*\bfloat-end\b[^>]*>([\s\S]*?)<\/span>/.exec(item)?.[1];
    const labelText = htmlToText(label);
    const valueText = value === undefined ? "" : htmlToText(value);
    if (labelText !== "" && valueText !== "") byLabel.set(labelText.toLowerCase(), valueText);
  }
  return { byLabel, skills };
}

/** The description block the page shows: an optional heading, then one div with the text. Its text keeps the punctuation that the `JobPosting` description drops. */
const DESCRIPTION_BLOCK = /<div\b[^>]*\bitemprop="description"[^>]*>\s*(?:<h2\b[^>]*>[\s\S]*?<\/h2>\s*)?<div\b[^>]*>([\s\S]*?)<\/div>\s*<\/div>/;

/** The description block's HTML, unless it is missing, empty or nests divs this parser cannot bound: then the `JobPosting` description. */
function descriptionHtml(html: string, posting: Record<string, unknown>): string | undefined {
  const block = DESCRIPTION_BLOCK.exec(html)?.[1];
  const usable = block !== undefined && !/<div\b/i.test(block) && htmlToText(block) !== "";
  return usable ? block : str(posting["description"]);
}

/** One offer page: the schema.org `JobPosting` it embeds, its description block, and what its facts list says (experience, contract, workday, function, skills). */
export function parseOfferPage(html: string): OfferDetail {
  const posting = readJobPosting(html);
  const organization = isObject(posting["hiringOrganization"]) ? posting["hiringOrganization"] : undefined;
  const employment = posting["employmentType"];
  const employmentType = Array.isArray(employment) ? nonEmpty(employment.map(str).filter((entry) => entry !== undefined).join(", ")) : str(employment);
  const description = descriptionHtml(html, posting);
  const { byLabel, skills } = facts(html);
  const title = str(posting["title"]);

  return {
    title: title === undefined ? undefined : htmlToText(title),
    company: str(organization?.["name"]),
    logo: str(organization?.["logo"]),
    datePosted: str(posting["datePosted"]),
    validThrough: str(posting["validThrough"]),
    employmentType,
    remote: str(posting["jobLocationType"])?.toUpperCase() === "TELECOMMUTE",
    location: location(posting),
    applicantLocationRequirements: applicantRequirements(posting["applicantLocationRequirements"]),
    description: description === undefined ? undefined : nonEmpty(redactContacts(htmlToText(description))),
    baseSalary: salary(posting["baseSalary"]),
    experience: byLabel.get("experiencia"),
    contractType: byLabel.get("tipo contrato"),
    workday: byLabel.get("jornada"),
    role: byLabel.get("funciones"),
    skills,
  };
}
