import { DEFAULT_LANG, MAX_PAGE, PAGE_SIZE } from "./ids.js";
import type { OfferDetail, OfferExperience, OfferLanguageSkill, OfferSummary, SearchPage } from "./shapes.js";
import { htmlToText, linksToText, redactContacts } from "./text.js";
import { webUrl } from "./urls.js";

/**
 * Reads the portal's JSON into the shapes in `shapes.ts`. The answers are not documented, so every member is read
 * defensively: a missing or oddly typed one is left undefined (or an empty list) and nothing here throws.
 *
 * Privacy: a vacancy's `personContacts` (names, emails, phones of the people who posted it) is never read, so it
 * cannot reach an output, and the free text an advertiser wrote goes through `redactContacts`.
 */

/** Characters a search snippet keeps. */
const SNIPPET_LENGTH = 300;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item !== "") : []);
const objects = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);

/** Epoch milliseconds to `yyyy-mm-dd` (UTC). */
function date(value: unknown): string | undefined {
  const ms = num(value);
  if (ms === undefined) return undefined;
  const parsed = new Date(ms);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString().slice(0, 10);
}

/** Advertiser markup to one line of plain text with contacts redacted. */
const clean = (value: unknown): string | undefined => {
  const text = str(value);
  if (text === undefined) return undefined;
  return redactContacts(htmlToText(linksToText(text))) || undefined; // one decoding pass: linksToText keeps entities
};

/** The first `SNIPPET_LENGTH` characters, cut at a word, with `…` when something was left out. */
function snippet(text: string | undefined): string | undefined {
  if (text === undefined || text.length <= SNIPPET_LENGTH) return text;
  const cut = text.slice(0, SNIPPET_LENGTH);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > SNIPPET_LENGTH / 2 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/** `Linares, ES61, ES`: the parts a place has, smallest first. */
/** Joins the parts of a place, skipping a part that repeats the one before it (a city given as its region code). */
const place = (...parts: (string | undefined)[]): string | undefined =>
  parts
    .filter((part): part is string => part !== undefined)
    .filter((part, index, kept) => index === 0 || part.toUpperCase() !== kept[index - 1]?.toUpperCase())
    .join(", ") || undefined;

const unique = (items: (string | undefined)[]): string[] => [...new Set(items.filter((item): item is string => item !== undefined))];

/** A search answer's `locationMap` (`{ES: ["ES61"]}`) as readable places. */
function mapLocations(value: unknown): string[] {
  if (!isObject(value)) return [];
  return unique(
    Object.entries(value).flatMap(([country, regions]) => {
      const codes = strings(regions);
      return codes.length === 0 ? [country.toUpperCase()] : codes.map((region) => place(region.toUpperCase(), country.toUpperCase()));
    }),
  );
}

/** A vacancy profile's `locations` as readable places. */
const profileLocations = (value: unknown): string[] =>
  unique(objects(value).map((loc) => place(str(loc.cityName), str(loc.region)?.toUpperCase(), str(loc.countryCode)?.toUpperCase())));

/** One page of a search answer. `page` is the page that was asked for; `lang` picks a translation when the vacancy has it. */
export function parseSearch(json: unknown, page: number, options: { lang?: string | undefined; pageSize?: number | undefined } = {}): SearchPage {
  const root = isObject(json) ? json : {};
  const pageSize = options.pageSize ?? PAGE_SIZE;
  const offers: OfferSummary[] = objects(root.jvs).flatMap((jv) => {
    const id = str(jv.id);
    if (id === undefined) return [];
    const languages = strings(jv.availableLanguages);
    const translations = isObject(jv.translations) ? jv.translations : {};
    const translated = options.lang !== undefined && isObject(translations[options.lang]) ? translations[options.lang] : undefined;
    const text = isObject(translated) ? translated : {};
    const employer = isObject(jv.employer) ? jv.employer : {};
    return [
      {
        id,
        title: clean(text.title) ?? clean(jv.title),
        employer: str(employer.name),
        locations: mapLocations(jv.locationMap),
        postedAt: date(jv.creationDate),
        updatedAt: date(jv.lastModificationDate),
        schedule: strings(jv.positionScheduleCodes),
        offering: str(jv.positionOfferingCode),
        snippet: snippet(clean(text.description) ?? clean(jv.description)),
        languages,
        url: webUrl(id, options.lang !== undefined && languages.includes(options.lang) ? options.lang : (languages[0] ?? DEFAULT_LANG)),
      },
    ];
  });
  const count = num(root.numberRecords);
  return { count, page, hasNextPage: page < MAX_PAGE && (count !== undefined ? page * pageSize < count : offers.length >= pageSize), offers };
}

function experience(value: unknown): OfferExperience[] {
  return objects(value).map((item) => {
    const measure = isObject(item.measure) ? item.measure : {};
    return { value: num(measure.value), unit: str(measure.unitCode), description: clean(item.description) };
  });
}

function languageSkills(value: unknown): OfferLanguageSkill[] {
  return objects(value).flatMap((item) => {
    const code = str(item.languageCode);
    return code === undefined ? [] : [{ code, level: str(item.desiredSkillLevel) ?? str(item.requiredSkillLevel) }];
  });
}

/**
 * One vacancy, from the profile in the language asked for, else the vacancy's preferred language, else the first.
 * Undefined when the answer holds no vacancy (no id, or no profile): the caller decides what that means.
 */
export function parseOffer(json: unknown, lang?: string): OfferDetail | undefined {
  if (!isObject(json)) return undefined;
  const id = str(json.id);
  const profiles = isObject(json.jvProfiles) ? json.jvProfiles : {};
  const available = Object.keys(profiles).filter((key) => isObject(profiles[key]));
  const preferred = str(json.preferredLanguage);
  const language = [lang, preferred].find((key): key is string => key !== undefined && available.includes(key)) ?? available[0];
  if (id === undefined || language === undefined) return undefined;
  const profile = profiles[language] as Json;
  const employer = isObject(profile.employer) ? profile.employer : {};
  const period = isObject(profile.employmentPeriod) ? profile.employmentPeriod : {};
  return {
    id,
    reference: str(json.reference),
    language,
    availableLanguages: available,
    title: clean(profile.title),
    description: clean(profile.description),
    employer: { name: str(employer.name), website: str(employer.website), sectors: strings(employer.sectorCodes), size: str(employer.organisationSizeCode) },
    locations: profileLocations(profile.locations),
    schedule: strings(profile.positionScheduleCodes),
    offering: str(profile.positionOfferingCode),
    positions: num(profile.numberOfPosts),
    period: { start: date(period.startDate), end: date(period.endDate), description: clean(period.periodDescription), immediateStart: typeof profile.immediateStartIndicator === "boolean" ? profile.immediateStartIndicator : undefined },
    experience: experience(profile.requiredExperiences),
    skills: strings(profile.requiredSkills),
    languages: languageSkills(profile.positionLanguages),
    workingLanguages: strings(profile.workingLanguageCodes),
    applicationInstructions: strings(profile.applicationInstructions).flatMap((instruction) => clean(instruction) ?? []),
    createdAt: date(json.creationDate),
    updatedAt: date(json.lastModificationDate),
    url: webUrl(id, language),
  };
}
