# @pontix/adapter-indeed

Pontix connector for [Indeed Spain](https://es.indeed.com): job offers from the public search. Read-only and
anonymous: it reads what a visitor without an account sees, from the HTML of the site's own pages, inside a real browser.

## Tools

| Tool | What it does |
| --- | --- |
| `indeed_search_offers` | The first page of a search (15 offers) and the total the site reports. Filters: `keyword`, `location` (at least one of the two) and `postedWithin` (`day`, `3days`, `week`, `2weeks`). |
| `indeed_get_offer` | One offer by `offer`: a 16-character job key as a search returns it, or an Indeed link holding `jk=` or `vjk=`. |

Both are read-only, need no account, carry the third-party-data flag `job text written by advertisers` and cache
their answer for five minutes. They run inside the real browser the runtime configures (`PONTIX_LOGIN_CDP_URL`):
the session opens the home page, then reads one same-origin page with `BrowserPage.fetch`, and closes the page. It
never evaluates script, copies a cookie, forges a token, hides the automation or solves a check. The manifest
declares `humanCheck` with `cf_clearance`, Cloudflare's clearance cookie, so the owner passes the check by hand from the panel.

Errors use the existing kinds: Cloudflare's check is `human_check_required`; Indeed asking to sign in (the
bot-detection page, a 401 or 403, or a fetch that cannot follow the redirect to `secure.indeed.com`) is
`upstream_unavailable` with a message saying the connector is anonymous only; a missing browser is `not_supported`;
a 429 is `rate_limited`; a 5xx is `upstream_unavailable`; an offer that is gone is `invalid_input`; and a page that
no longer has the expected shape is `upstream_changed`.

The owner accepted the robots.txt and terms-of-service risk of reading the site this way, for personal, low-volume,
read-only use.

## Building blocks

- `src/urls.ts`: `searchPath` (keyword, place, how recently posted), `offerPath` (the search URL that opens one offer),
  `parseJobkey` (a 16-character job key, or an Indeed link holding one) and `webUrl` (the public offer link, for people only).
- `src/blobs.ts`: pulls the two JSON documents the page assigns in inline scripts, with a string-aware scanner.
- `src/page.ts`: `pageKind` tells a results page from a Cloudflare check, a sign-in wall and anything else.
- `src/parse.ts`: `parseSearch` and `parseOffer` read those documents into summaries and one offer.
- `src/text.ts`: HTML-to-text helpers and redaction of emails and phone numbers.

## Limits found live (2026-12-22)

- Only the first page of results is available without an account: page 2 redirects to the sign-in.
- `/viewjob?jk=` answers an anonymous visitor with Indeed's bot check, so an offer is opened through
  `/jobs?l=<place>&vjk=<jobkey>` instead. A bare `/jobs?vjk=` carries no data.

## Licence

AGPL-3.0-only.
