/** What the parsers return, and nothing of the site's own markup. */

export type RemoteMode = "remote" | "onsite" | "hybrid";

/** The minimum experience the site's filter offers. */
export type ExperienceLevel = "none" | "1y" | "2y" | "3y" | "3-5y" | "5y+" | "10y+";

export interface SearchQuery {
  keyword?: string | undefined;
  /** A province by name, as the site's filter lists it; case and accents do not matter. */
  province?: string | undefined;
  remote?: RemoteMode | undefined;
  experience?: ExperienceLevel | undefined;
  /** 1-based result page, 30 offers each. */
  page?: number | undefined;
}

/** One card of a results page. Anything the card does not show is undefined. */
export interface OfferSummary {
  /** The hex id the site's offer URLs end with (`rf-<id>`). */
  id: string;
  url: string;
  title: string | undefined;
  company: string | undefined;
  /** What the card says about where the work is, as written: `100% remoto`, `Madrid`, `Barcelona`. */
  workplace: string | undefined;
  /** Derived when the card says it plainly (`100% remoto`, `(Híbrido)`, `Presencial`); a bare city leaves it undefined. */
  remoteMode: RemoteMode | undefined;
  /** `yyyy-mm-dd`. */
  postedAt: string | undefined;
  /** Whether the card carries the site's "Actualizada" badge. */
  updated: boolean;
  skills: string[];
  /** The start of the description the card shows, cut by the site. */
  snippet: string | undefined;
  /** The job function the card lists under the place, such as `Programador`. */
  role: string | undefined;
}

export interface SearchPage {
  offers: OfferSummary[];
  hasNextPage: boolean;
}

export interface Salary {
  currency: string | undefined;
  min: number | undefined;
  max: number | undefined;
  /** A single figure when the site gives no range. */
  value: number | undefined;
  /** `YEAR`, `MONTH`, `HOUR`... as schema.org spells it. */
  unit: string | undefined;
}

export interface OfferLocation {
  locality: string | undefined;
  region: string | undefined;
  country: string | undefined;
}

export interface OfferDetail {
  title: string | undefined;
  company: string | undefined;
  logo: string | undefined;
  /** `yyyy-mm-dd`, as the page's data gives it. */
  datePosted: string | undefined;
  validThrough: string | undefined;
  /** schema.org's own words, joined with a comma when there are several: `FULL_TIME`. */
  employmentType: string | undefined;
  /** Whether the page's data marks the job as remote (`TELECOMMUTE`). */
  remote: boolean;
  location: OfferLocation | undefined;
  applicantLocationRequirements: string[];
  /** Plain text, with contact details redacted. */
  description: string | undefined;
  baseSalary: Salary | undefined;
  /** From the facts list of the page, as written: `Más de 5 años`. */
  experience: string | undefined;
  contractType: string | undefined;
  workday: string | undefined;
  role: string | undefined;
  skills: string[];
}
