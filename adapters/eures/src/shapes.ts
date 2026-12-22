/** What the parsers return, and nothing of the portal's own JSON. */

/** The `positionScheduleCodes` the search filter accepts (verified live). */
export type Schedule = "fulltime" | "parttime" | "flextime";

/** The `requiredExperienceCodes` the search filter accepts. */
export type Experience = "none_required" | "up_to_1_year" | "between_1_and_2_years" | "between_2_and_5_years" | "more_than_5_years";

/** How recent a vacancy is: the portal's `publicationPeriod` values `LAST_DAY`, `LAST_THREE_DAYS`, `LAST_WEEK`, `LAST_MONTH`. */
export type PostedWithin = "day" | "3days" | "week" | "month";

export interface SearchQuery {
  keyword?: string | undefined;
  /** ISO 3166-1 alpha-2, any case. Default `es`. */
  country?: string | undefined;
  /** A NUTS code inside the country (`es30`), any case. */
  region?: string | undefined;
  schedule?: Schedule | undefined;
  experience?: Experience | undefined;
  postedWithin?: PostedWithin | undefined;
  /** 1-based result page. */
  page?: number | undefined;
}

/** A ready request: the URL, and the JSON body to POST to it. */
export interface SearchRequest {
  url: string;
  body: Record<string, unknown>;
}

/** One vacancy of a results page. Anything the answer does not hold is undefined. */
export interface OfferSummary {
  id: string;
  title: string | undefined;
  employer: string | undefined;
  /** Human readable: `Linares, ES61, ES`, or `ES61, ES` when the vacancy gives no city. */
  locations: string[];
  /** `yyyy-mm-dd`, when the vacancy was created. */
  postedAt: string | undefined;
  /** `yyyy-mm-dd`, when the vacancy was last changed: the date the `postedWithin` filter matches. */
  updatedAt: string | undefined;
  schedule: string[];
  offering: string | undefined;
  /** The start of the description, contacts redacted. */
  snippet: string | undefined;
  /** Languages the vacancy is available in. */
  languages: string[];
  /** The vacancy's page on the EURES portal. */
  url: string;
}

export interface SearchPage {
  count: number | undefined;
  page: number;
  hasNextPage: boolean;
  offers: OfferSummary[];
}

export interface OfferExperience {
  value: number | undefined;
  unit: string | undefined;
  description: string | undefined;
}

export interface OfferLanguageSkill {
  code: string;
  level: string | undefined;
}

export interface OfferDetail {
  id: string;
  reference: string | undefined;
  /** The language this profile is written in. */
  language: string | undefined;
  /** Every language the vacancy has a profile in. */
  availableLanguages: string[];
  title: string | undefined;
  /** Plain text, contacts redacted. */
  description: string | undefined;
  employer: { name: string | undefined; website: string | undefined; sectors: string[]; size: string | undefined };
  locations: string[];
  schedule: string[];
  offering: string | undefined;
  positions: number | undefined;
  period: { start: string | undefined; end: string | undefined; description: string | undefined; immediateStart: boolean | undefined };
  experience: OfferExperience[];
  /** ESCO skill URIs, as the portal gives them (it gives no labels). */
  skills: string[];
  languages: OfferLanguageSkill[];
  workingLanguages: string[];
  /** Plain text, contacts redacted. Links keep their address in brackets. */
  applicationInstructions: string[];
  createdAt: string | undefined;
  updatedAt: string | undefined;
  url: string;
}
