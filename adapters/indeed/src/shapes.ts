/** What the parsers return, and nothing of the site's own JSON. */

export type PostedWithin = "day" | "3days" | "week" | "2weeks";

export interface SearchQuery {
  keyword?: string | undefined;
  location?: string | undefined;
  postedWithin?: PostedWithin | undefined;
}

/** One offer of a results page. Anything the card does not hold is undefined. */
export interface OfferSummary {
  /** The 16-character job key. */
  id: string;
  title: string | undefined;
  company: string | undefined;
  location: string | undefined;
  remote: boolean;
  /** `yyyy-mm-dd`, from the publication date. */
  postedAt: string | undefined;
  /** The site's own wording, such as "Hace 3 días". */
  postedAgo: string | undefined;
  jobTypes: string[];
  salary: string | undefined;
  /** The start of the card's text, plain, contacts redacted. */
  snippet: string | undefined;
  sponsored: boolean;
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
  jobType: string | undefined;
  salary: string | undefined;
  benefits: string[];
  /** Plain text, contacts redacted. */
  description: string | undefined;
  url: string;
}
