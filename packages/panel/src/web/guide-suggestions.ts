/**
 * The connectors the first-run guide suggests, and why only these.
 *
 * A new owner has an empty panel and nothing set up, so the guide may only offer
 * what works the moment it is switched on: no account, no credentials, no
 * browser sign-in, and no tool that returns other people's data (which needs a
 * consent of its own). Checked against each connector's source:
 *
 *   fuel   `credentials: { fields: [] }`, no `browserOrigins`, no tool declares
 *          `thirdPartyData`. The Ministry's open data.
 *   renfe  the same: `credentials: { fields: [] }`, no `browserOrigins`, no
 *          `thirdPartyData`. Renfe's open data and its public sales site.
 *
 * Left out on purpose, and why: alsa, iryo, trainline, idealista, indeed and glassdoor run in a
 * real browser the owner may have to watch; fotocasa's, tecnoempleo's, eures's, indeed's and glassdoor's tools return text
 * written by advertisers or employers, so each needs third-party-data consent; the rest need an
 * account or a sign-in. Adding an id here is a claim about its source, so check
 * `credentials`, `browserOrigins` and `thirdPartyData` first.
 *
 * The sentence and the example question for each live in the dictionary
 * (`guide.connectors`), whose type is keyed by these ids.
 */
export const GUIDE_SUGGESTIONS = ["fuel", "renfe"] as const;

export type SuggestedId = (typeof GUIDE_SUGGESTIONS)[number];

export function isSuggested(id: string): id is SuggestedId {
  return (GUIDE_SUGGESTIONS as readonly string[]).includes(id);
}
