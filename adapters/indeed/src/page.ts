import { extractAssignedJson, INITIAL_DATA, JOB_CARDS } from "./blobs.js";

/**
 * What a response from es.indeed.com is, judged from its HTML text alone.
 *
 * - `results`: a page that carries the inline data (a search, or the offer a `vjk` opened).
 * - `challenge`: Cloudflare's interstitial. Ordinary Indeed pages also include a `challenge-platform` script (its
 *   JavaScript detection), so the bare path is not a signal; the page title, the challenge form and the
 *   orchestrate script are.
 * - `signin`: a page that sends the visitor to log in: the sign-in wall (page 2 onwards needs an account) and
 *   Indeed's anonymous bot detection, a small "Authenticating..." page that redirects to the login.
 * - `unknown`: anything else.
 *
 * The caller decides what each means; the connector never solves a check and never signs in.
 */
export type PageKind = "results" | "challenge" | "signin" | "unknown";

const CHALLENGE =
  /<title>\s*(?:just a moment|attention required|access denied|un momento|verificando)|challenge-platform\/h\/[^"']*\/orchestrate\/|id="challenge-form"|cf-browser-verification/i;
const SIGN_IN = /<title>\s*authenticating\b|bot-detection-anonymous|branding=(?:login-required|page-two-signin)|secure\.indeed\.com\/auth/i;

/** The blobs are the proof of a data page, so offer text that mentions a check cannot turn one into a challenge. */
const hasData = (html: string): boolean => extractAssignedJson(html, INITIAL_DATA) !== undefined || extractAssignedJson(html, JOB_CARDS) !== undefined;

export function pageKind(html: string): PageKind {
  if (hasData(html)) return "results";
  if (CHALLENGE.test(html)) return "challenge";
  if (SIGN_IN.test(html)) return "signin";
  return "unknown";
}
