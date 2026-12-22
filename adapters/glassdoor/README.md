# @pontix/adapter-glassdoor

Pontix connector for [Glassdoor Spain](https://www.glassdoor.es): job offers from the public search. Read-only and
anonymous: it reads what a visitor without an account sees, from the HTML of the site's own pages, inside a real browser.

## Tools

| Tool | What it does |
| --- | --- |
| `glassdoor_search_offers` | The first page of a search (up to 30 offers), the total the site reports and the city the name was resolved to. Filters: `keyword`, `location` (the name of a Spanish city; at least one of the two) and `postedWithin` (`day`, `3days`, `week`, `2weeks`). |
| `glassdoor_get_offer` | One offer by `offer`: a listing id as a search returns it, or a Glassdoor link holding `jl=` or `jobListingId=`. |

Both are read-only, need no account, carry the third-party-data flag `job text written by advertisers` and cache
their answer for five minutes. They run inside the real browser the runtime configures (`PONTIX_LOGIN_CDP_URL`):
the session opens the home page, reads the city autocomplete and the search page (or just the page that carries the
offer) with `BrowserPage.fetch`, all in one browser page that is closed when the call ends. It never evaluates
script, copies a cookie, forges a token, hides the automation or solves a check. The manifest declares `humanCheck`
with `cf_clearance`, Cloudflare's clearance cookie, so the owner passes the check by hand from the panel.

Errors use the existing kinds: the visitor check (even on a 403 or 503) is `human_check_required`; a missing browser is
`not_supported`; a 429 is `rate_limited`; a 5xx, a 401/403 that is not the check, or a failed fetch is
`upstream_unavailable` (no sign-in redirect was ever seen on Glassdoor, so none is reported); an offer that is gone, or a
city Glassdoor does not know, is `invalid_input`; and a page or autocomplete answer that no longer has the expected
shape is `upstream_changed`.

The owner accepted the robots.txt and terms-of-service risk of reading the site this way, for personal, low-volume,
read-only use.

## Building blocks

- `src/urls.ts`: `locationLookupPath` (the city autocomplete), `searchPath` (keyword, city, how recently posted, and the
  listing whose detail the page should carry), `offerPath` (the search that opens one offer) and `webUrl` (a public link, for people only).
- `src/ids.ts`: `parseListingId` (a listing id, or a Glassdoor link holding `jl=` or `jobListingId=`).
- `src/flight.ts`: decodes the Next.js flight (`self.__next_f.push` strings and their text rows, cut by UTF-8 byte length).
- `src/blobs.ts`: pulls JSON values out of that text with a string-aware scanner. Nothing is evaluated.
- `src/page.ts`: `pageKind` tells a results page from the visitor check and anything else.
- `src/parse.ts`: `parseLocations`, `parseSearch` and `parseOffer` read those into cities, summaries and one offer.
- `src/text.ts`: HTML-to-text helpers and redaction of emails and phone numbers.

## Limits found live (2026-12-22)

- The listing page (`/job-listing/...?jl=`) answers an anonymous visitor with a 403 "Security | Glassdoor" check. Any
  search page plus `?jl=<listingId>` carries that listing's detail instead; an unknown id shows the first result's, so
  the selected id is compared with the requested one.
- Only the first page of results (30 listings) is available: `_IP2` returns the same listings.
- The keyword and the city are read from the path by offsets, so the path is built from slugs; regions are not honored, cities only.

## Licence

AGPL-3.0-only.
