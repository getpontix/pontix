/** What the parsers return, and nothing of the site's own JSON. */

export type PostedWithin = "day" | "3days" | "week" | "2weeks";

/** A city the location autocomplete returned: the id goes in the search path. */
export interface City {
  id: number;
  name: string;
}

export interface SearchQuery {
  keyword?: string | undefined;
  city?: City | undefined;
  postedWithin?: PostedWithin | undefined;
  /** The listing whose detail the page should carry (`jl`). */
  jobId?: string | undefined;
}

/** One city the autocomplete returned. */
export interface Location {
  id: number;
  name: string;
  /** The autonomous community or province (`stateName`). */
  region: string | undefined;
  /** Two-letter country code. */
  country: string | undefined;
}

/**
 * The pay the listing shows, as the site gives it. `min`, `median` and `max` are the 10th, 50th and 90th percentile
 * figures the page holds (equal when the advertiser gives one figure), and `source` says who they come from (for
 * example `EMPLOYER_PROVIDED`). Absent when the listing shows no pay.
 */
export interface Salary {
  /** The site's own period word, such as `ANNUAL`. */
  period: string;
  currency: string | undefined;
  min: number | undefined;
  median: number | undefined;
  max: number | undefined;
  source: string | undefined;
}

/** One offer of a results page. Anything the card does not hold is undefined. */
export interface OfferSummary {
  /** The listing id, as a string. */
  id: string;
  title: string | undefined;
  company: string | undefined;
  location: string | undefined;
  postedAgoDays: number | undefined;
  easyApply: boolean;
  sponsored: boolean;
  salary: Salary | undefined;
  /** The start of the description the card shows, plain, contacts redacted. */
  snippet: string | undefined;
  /** The public offer page, for a person to open. */
  url: string;
}

export interface SearchPage {
  attribution: string;
  /** The total the site reports for the search. */
  count: number | undefined;
  shown: number;
  offers: OfferSummary[];
  /** Why there is no next page. */
  note: string;
}

export interface Offer {
  id: string;
  title: string | undefined;
  company: string | undefined;
  location: string | undefined;
  postedAgoDays: number | undefined;
  easyApply: boolean;
  expired: boolean;
  salary: Salary | undefined;
  skills: string[];
  education: string[];
  /** The employer's overall rating (0 to 5), when the page shows one. */
  employerRating: number | undefined;
  /** Plain text with paragraphs kept, contacts redacted. */
  description: string | undefined;
  url: string;
}
