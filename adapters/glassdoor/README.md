# @pontix/adapter-glassdoor

Pontix connector for [Glassdoor Spain](https://www.glassdoor.es): job offers from the public search. Read-only and
anonymous: it reads what a visitor without an account sees, from the HTML of the site's own pages, inside a real browser.

**Status: in progress.** The package is `private` until the tools land. This version only ships the building
blocks (URL builders, the decoder of the page's data and the parsers). The connector's tools are not registered yet,
so it does nothing when installed.

## What is here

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
