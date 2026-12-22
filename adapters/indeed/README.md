# @pontix/adapter-indeed

Pontix connector for [Indeed Spain](https://es.indeed.com): job offers from the public search. Read-only and
anonymous: it reads what a visitor without an account sees, from the HTML of the site's own pages, inside a real browser.

**Status: in progress.** The package is `private` until the tools land. This version only ships the building
blocks (URL builders and the parsers for a search page and an offer page). The connector's tools are not
registered yet, so it does nothing when installed.

## What is here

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
