import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID, SITE } from "./ids.js";
import type { FeatureGroup, Listing, ListingDetail, ListingPage, Operation } from "./shapes.js";
import { attr, decodeEntities, linesOf, parsePrice, redactContacts, spanishNumber, textOf } from "./text.js";

const changed = (message: string): PontixError => new PontixError("upstream_changed", message, { adapterId: ADAPTER_ID });

const RESULTS_PER_PAGE = 30;

/** The first capture of `pattern` in `html`, or undefined. */
const first = (html: string, pattern: RegExp): string | undefined => pattern.exec(html)?.[1];

/** What a floor looks like at the start of a card's or a detail's floor text: `2ª planta`, `Bajo`, `Sótano`. */
const FLOOR = /^(\d+ª planta|Bajo|Sótano|Semisótano|Entreplanta|Ático)\b/i;

export interface Basics {
  sizeM2: number | null;
  rooms: number | null;
  floor: string | null;
  features: string[];
  published: string | null;
}

const isPublished = (text: string): boolean => /^Publicado\b/i.test(text) || /^\d{1,2}\s+[a-zç]{3}$/i.test(text) || /^\d+ (?:minutos?|horas?)$/i.test(text);

/** The site's own wording of how long ago a card was published: `3 horas` is `hace 3 horas`; a date or `Publicado ayer` stay as they are. */
const publishedText = (text: string): string => (/^\d+ (?:minutos?|horas?)$/i.test(text) ? `hace ${text}` : text);

/** Splits a floor text such as `2ª planta exterior con ascensor` into the floor and the rest (`exterior`, `con ascensor`). */
function splitFloorText(text: string): { floor: string | null; rest: string[] } {
  const found = FLOOR.exec(text);
  const floor = found?.[1] ?? null;
  const remainder = floor === null ? text : text.slice(floor.length);
  const rest: string[] = [];
  for (const part of remainder.matchAll(/(exterior|interior|(?:con|sin) ascensor)/gi)) rest.push((part[1] as string).toLowerCase());
  // Text that names none of these is a feature of its own, and is kept whole.
  if (floor === null && rest.length === 0 && remainder.trim() !== "") rest.push(remainder.trim());
  return { floor, rest };
}

const isFloorText = (text: string): boolean => FLOOR.test(text) || /\b(?:exterior|interior)\b/i.test(text) || /\b(?:con|sin) ascensor\b/i.test(text);

/** Reads the short facts of a card (or of a detail's summary line): size, rooms, floor, published, and what is left as features. */
export function readBasics(texts: readonly string[]): Basics {
  const basics: Basics = { sizeM2: null, rooms: null, floor: null, features: [], published: null };
  for (const raw of texts) {
    const text = raw.replace(/\s+/g, " ").trim();
    if (text === "") continue;
    const size = /^([\d.,]+)\s*m²$/.exec(text);
    const rooms = /^(\d+)\s*hab\.?$/i.exec(text);
    if (size?.[1] !== undefined) basics.sizeM2 ??= spanishNumber(size[1]);
    else if (rooms?.[1] !== undefined) basics.rooms ??= Number(rooms[1]);
    else if (isFloorText(text)) {
      const { floor, rest } = splitFloorText(text);
      basics.floor ??= floor;
      basics.features.push(...rest);
    } else if (isPublished(text)) basics.published ??= publishedText(text);
    else basics.features.push(text);
  }
  return basics;
}

/** The description a card carries: the `<p class="ellipsis">`, cut by the site, with contact details redacted. */
function cardDescription(block: string): string | null {
  const html = first(block, /<div class="item-description[^"]*"[^>]*>([\s\S]*?)<\/div>/);
  if (html === undefined) return null;
  const text = redactContacts(linesOf(html).join("\n"));
  return text === "" ? null : text;
}

/** The business that advertises a card: its logo's title. A private advertiser has no logo, and nothing of theirs is read. */
function cardAgency(block: string): string | undefined {
  const branding = first(block, /<picture class="logo-branding">([\s\S]*?)<\/picture>/);
  if (branding === undefined) return undefined;
  const anchor = /<a\b[^>]*>/.exec(branding)?.[0];
  const name = (anchor === undefined ? undefined : attr(anchor, "title")) ?? undefined;
  return name === undefined || name.trim() === "" ? undefined : name.trim();
}

function parseCard(id: string, block: string): Listing {
  const anchor = [...block.matchAll(/<a\b[^>]*>/g)].map((match) => match[0]).find((tag) => /\bitem-link\b/.test(attr(tag, "class") ?? ""));
  const href = anchor === undefined ? undefined : attr(anchor, "href");
  const idFromHref = href === undefined ? undefined : /^\/inmueble\/(\d+)\//.exec(href)?.[1];
  if (anchor === undefined || idFromHref === undefined) throw changed(`An idealista listing card (${id}) no longer has its link to /inmueble/<id>/.`);

  const priceTag = [...block.matchAll(/<span\b[^>]*>/g)].map((match) => match[0]).find((tag) => /\bitem-price\b/.test(attr(tag, "class") ?? ""));
  const priceText = (priceTag === undefined ? undefined : attr(priceTag, "data-price")) ?? first(block, /<span class="item-price[^"]*"[^>]*>([\s\S]*?)<\/span><\/span>/);
  const price = priceText === undefined ? null : parsePrice(textOf(priceText));
  if (price === null) throw changed(`An idealista listing card (${id}) no longer shows a price the connector can read.`);

  const previous = first(block, /<span class="pricedown_price">([\s\S]*?)<\/span>/);
  const previousPrice = previous === undefined ? null : parsePrice(textOf(previous));

  const details = [...block.matchAll(/<span\b[^>]*class="item-detail[^"]*"[^>]*>([\s\S]*?)<\/span>/g)].map((match) => textOf(match[1] as string));
  const basics = readBasics(details);
  const title = textOf(first(block, new RegExp(`<a\\b[^>]*href="/inmueble/${idFromHref}/"[^>]*>([\\s\\S]*?)</a>`)) ?? "") || (attr(anchor, "title") ?? "");
  const agency = cardAgency(block);

  return {
    id: idFromHref,
    url: `${SITE}/inmueble/${idFromHref}/`,
    title,
    priceEur: price.amount,
    pricePeriod: price.period,
    ...(previousPrice === null ? {} : { previousPriceEur: previousPrice.amount }),
    sizeM2: basics.sizeM2,
    rooms: basics.rooms,
    floor: basics.floor,
    features: basics.features,
    description: cardDescription(block),
    ...(agency === undefined ? {} : { agency }),
    published: basics.published,
  };
}

/** The number a results page's heading starts with: `2.455 casas y pisos...` is 2455. */
function totalOf(html: string): number | null {
  const heading = first(html, /<h1\b[^>]*>([\s\S]*?)<\/h1>/);
  const found = heading === undefined ? undefined : /^(\d[\d.]*)\b/.exec(textOf(heading))?.[1];
  return found === undefined ? null : spanishNumber(found);
}

/**
 * One page of search results. Listing cards are the `<article>` elements that carry a `data-element-id`; the shared-room
 * banner is an `<article>` too and has none. No cards is an empty search only when the page's own heading says zero:
 * otherwise the markup changed, and an empty answer would be a lie.
 */
export function parseListingPage(html: string, page: number): ListingPage {
  const listings: Listing[] = [];
  let unreadable: PontixError | undefined;
  let skipped = 0;
  for (const match of html.matchAll(/<article\b([^>]*)>([\s\S]*?)<\/article>/g)) {
    const id = attr(`<article${match[1] as string}>`, "data-element-id");
    if (id === undefined || !/^\d+$/.test(id)) continue;
    // One card the connector cannot read (a price on request, say) must not cost the rest of the page.
    try {
      listings.push(parseCard(id, match[2] as string));
    } catch (error) {
      // Only a card the connector cannot read is skipped; anything else is a bug and must surface.
      if (!(error instanceof PontixError) || error.code !== "upstream_changed") throw error;
      unreadable ??= error;
      skipped += 1;
    }
  }
  // Only when no card at all could be read is the markup what changed.
  if (listings.length === 0 && unreadable !== undefined) throw unreadable;
  const total = totalOf(html);
  if (listings.length === 0 && total !== 0) {
    throw changed("An idealista results page has no listing cards and does not say that nothing matched; its markup has probably changed.");
  }
  return { total, page, hasNextPage: /<li class="next"/.test(html), listings, skipped };
}

/** The groups of the site's feature lists (`Características básicas`, `Edificio`...), without the energy label rows that hold only an icon. */
function featureGroups(html: string): FeatureGroup[] {
  const groups: FeatureGroup[] = [];
  const section = first(html, /<section id="details"[^>]*>([\s\S]*?)<\/section>/) ?? html;
  const pattern = /<h2 class="details-property-h2">([\s\S]*?)<\/h2>\s*<div class="details-property_features">([\s\S]*?)<\/ul>/g;
  for (const match of section.matchAll(pattern)) {
    const items = [...(match[2] as string).matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)]
      .map((item) => textOf(item[1] as string))
      .filter((item) => item !== "" && !item.endsWith(":"));
    if (items.length > 0) groups.push({ title: textOf(match[1] as string), items });
  }
  return groups;
}

const operationOf = (title: string): Operation | null => (/^Alquiler\b/i.test(title) ? "rent" : /^Venta\b/i.test(title) ? "sale" : null);

/**
 * One listing's page. The title and the price are required; everything else is optional, because a listing can omit it.
 * The page's `var config` script holds nothing but UI flags, so the data is read from the markup.
 */
export function parseListingDetail(html: string, id: string): ListingDetail {
  const title = first(html, /<span class="main-info__title-main">([\s\S]*?)<\/span>/);
  if (title === undefined) throw changed("An idealista listing page no longer has its title.");

  const priceHtml = first(html, /<span class="info-data-price">([\s\S]*?)<\/span>\s*<\/div>/) ?? first(html, /<strong class="price">([\s\S]*?)<\/strong>/);
  const price = priceHtml === undefined ? null : parsePrice(textOf(priceHtml));
  if (price === null) throw changed("An idealista listing page no longer shows a price the connector can read.");

  const summary = first(html, /<div class="info-features">([\s\S]*?)<\/div>\s*<div id="favorites-lists-root"/) ?? first(html, /<div class="info-features">([\s\S]*?)<\/div>/);
  const basics = readBasics(summary === undefined ? [] : linesOf(summary));
  const groups = featureGroups(html);
  const all = groups.flatMap((group) => group.items);
  const find = (pattern: RegExp): string | undefined => all.map((item) => pattern.exec(item)?.[1]).find((value) => value !== undefined);

  const built = find(/^([\d.,]+)\s*m²\s*construidos/i);
  const usable = find(/^([\d.,]+)\s*m²\s*útiles/i);
  const bathrooms = find(/^(\d+)\s*baños?\b/i);
  const rooms = basics.rooms ?? (find(/^(\d+)\s*habitaci/i) === undefined ? null : Number(find(/^(\d+)\s*habitaci/i)));

  const perM2 = first(html, /Precio por m²:<\/span>\s*<span[^>]*>([\s\S]*?)<\/span>/);
  const perM2Value = perM2 === undefined ? undefined : /([\d.]+(?:,\d+)?)\s*€/.exec(textOf(perM2))?.[1];

  const descriptionHtml = first(html, /<div class="adCommentsLanguage[^"]*"[^>]*>([\s\S]*?)<\/div>/);
  const description = descriptionHtml === undefined ? "" : redactContacts(linesOf(descriptionHtml).join("\n"));

  const advertiserName = first(html, /<div class="professional-name">\s*<div class="name">([\s\S]*?)<\/div>/);
  const business = advertiserName === undefined ? "" : textOf(advertiserName);
  const updated = /Anuncio actualizado\s+([^<\n]+)/i.exec(decodeEntities(html))?.[1]?.trim();
  const typology = first(html, /<strong class="typology">([\s\S]*?)<\/strong>/);
  const minor = first(html, /<span class="main-info__title-minor">([\s\S]*?)<\/span>/);

  return {
    id,
    url: `${SITE}/inmueble/${id}/`,
    title: textOf(title),
    operation: operationOf(textOf(title)),
    propertyType: typology === undefined || textOf(typology) === "" ? null : textOf(typology),
    location: minor === undefined || textOf(minor) === "" ? null : textOf(minor),
    priceEur: price.amount,
    pricePeriod: price.period,
    pricePerM2Eur: perM2Value === undefined ? null : spanishNumber(perM2Value),
    sizeM2: built === undefined ? basics.sizeM2 : spanishNumber(built),
    usableM2: usable === undefined ? null : spanishNumber(usable),
    rooms,
    bathrooms: bathrooms === undefined ? null : Number(bathrooms),
    floor: basics.floor,
    featureGroups: groups,
    description: description === "" ? null : description,
    // A private advertiser is called `Particular` and their name is never read; only a business is named.
    // `Profesional` is the site's label for a business whose name it shows elsewhere, not a name.
    ...(business === "" || /^(Particular|Profesional)$/i.test(business) ? {} : { agency: business }),
    ...(updated === undefined || updated === "" ? {} : { updatedAt: updated }),
  };
}

export { RESULTS_PER_PAGE };
