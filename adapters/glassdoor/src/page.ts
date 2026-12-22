import { readFlight } from "./flight.js";

/**
 * What a response from www.glassdoor.es is, judged from its HTML text alone.
 *
 * - `results`: a page that carries listings or the selected job in its data.
 * - `challenge`: the visitor check. A listing page (`/job-listing/`) answers an anonymous visitor with a 403 titled
 *   "Security | Glassdoor" (Cloudflare's page), and Cloudflare's own interstitial is "Just a moment...". A bare
 *   `challenge-platform` script is not a signal: it is how Cloudflare's detection is loaded and ordinary pages can have it, so
 *   only the title, the check's own markup and the orchestrate script count.
 * - `unknown`: anything else.
 *
 * No sign-in wall was seen on an anonymous visit (page 2 simply repeats page 1), so there is no `signin` kind; when
 * one is seen it is added with its marker. The caller decides what each kind means; the connector never solves a
 * check and never signs in.
 */
export type PageKind = "results" | "challenge" | "unknown";

const CHALLENGE =
  /<title>\s*(?:security \| glassdoor|just a moment|attention required|access denied|un momento)|challenge-platform\/h\/[^"']*\/orchestrate\/|id="challenge-form"|cferror_details|cf-browser-verification|__cf_chl_/i;

/** The data is the proof of a data page, so offer text that mentions a check cannot turn one into a challenge. */
function hasData(html: string): boolean {
  const { json } = readFlight(html);
  return json.includes('"jobListings":[') || json.includes('"jobListingDetails":{');
}

export function pageKind(html: string): PageKind {
  if (hasData(html)) return "results";
  if (CHALLENGE.test(html)) return "challenge";
  return "unknown";
}
