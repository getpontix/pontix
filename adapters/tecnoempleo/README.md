# @pontix/adapter-tecnoempleo

Pontix connector for [Tecnoempleo](https://www.tecnoempleo.com), the Spanish IT job board.
Anonymous and read-only: it reads what a visitor sees, over plain HTTP.

**Status: in progress.** The package is `private` until the tools land. This version only ships the building blocks (search URLs and the parsers for a
results page and an offer page). The connector's tools are not registered yet, so it does nothing when
installed.

## What is here

- `src/urls.ts`: builds search URLs (keyword, province, remote mode, minimum experience, page) and validates
  offer URLs, accepting only the site's own host.
- `src/parse.ts`: `parseSearchPage` reads a results page into offer summaries; `parseOfferPage` reads an offer
  from the `JobPosting` data the page embeds.
- `src/text.ts`: HTML-to-text helpers and redaction of emails and phone numbers in advertiser text.

## Licence

AGPL-3.0-only.
