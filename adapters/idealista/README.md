# @pontix/adapter-idealista

Searches homes for rent or for sale on [idealista](https://www.idealista.com) in a place, with
price, size and bedroom filters, and reads one listing, as a visitor to idealista.com sees them.

- Category: `marketplace` (the closest in the closed list), country `ES`.
- Source kind: `private_api`, reached through a real browser. The data is read from the HTML of the
  site's own pages, which are not an API and can change without warning. The site's `robots.txt`
  disallows `/ajax/*`, so there is no JSON to call and no place autocomplete.
- Access: anonymous and read-only. No account, no sign-in, no credential.
- Pages confirmed 2026-12-12 against the live site, from a real browser: a rental search (Madrid,
  up to 1.500 EUR), a sale search (Valencia) and one listing. Not yet confirmed live: see
  [What is not confirmed](#what-is-not-confirmed).

## It needs a real browser, and may ask you to pass a check

idealista.com is protected by DataDome (and Cloudflare in front of it). A visit through the Pontix
browser loads the site, but the protection may answer a request with an interstitial or send the
page to its own check, which only a person may pass. Pontix does not click or solve anything and
does not hide that its browser is automated. **You** pass the check, by hand:

1. A call that meets the check fails with `human_check_required`, and the panel shows a notice on
   the idealista card.
2. **Confirm you're human** opens idealista in the Pontix browser (the window the viewer shows).
   You pass the check; the page closes by itself and the notice goes away.
3. The connector's calls run in that same browser, so they carry the cookie your pass earned
   (`datadome`).

This needs the compose `browser` service through `PONTIX_LOGIN_CDP_URL`. With none, every tool
answers `not_supported`. When the check comes back, the connector stops with
`human_check_required` again and the panel asks again; it never tries to get past it. See the
[adapter guide](../../docs/adapter-guide.md#when-the-site-shows-a-human-check).

## Policy

Per [docs/legal.md](../../docs/legal.md), the connector may run its data calls in a real browser
for your own low-volume use, and you may pass a site's human check yourself. It navigates and
fetches what the site's own page could fetch; it never forges or replays a token, copies cookies
out of the browser, spoofs a fingerprint, or clicks or solves a challenge. The account and IP risk
is yours, and idealista's terms may forbid automated access even so: read them before you connect.
Keep it personal and occasional: one page is read per call.

## Credentials

None. The connector declares no credential field.

## Tools

| Tool | Read-only | What it does |
| --- | --- | --- |
| `idealista_search_listings` | yes | `operation` (`rent` or `sale`), `location` (idealista's URL slug), optional `minPrice`, `maxPrice` (euros, per month when renting), `minSize` (m²), `bedrooms` (1, 2 or 3 exactly, 4 for four or more) and `page` (1 to 60, default 1, 30 listings each). Returns the match `total` when the page's heading gives one, the page, whether there is a next page, the cheapest listing of the page and, per listing: `id`, `url`, `title`, `priceEur`, `pricePeriod` (`month` or null), `previousPriceEur` when the card shows a reduction, `sizeM2`, `rooms`, `floor`, `features`, a short `description`, `published` and `agency` when a business advertises. Cached 5 minutes |
| `idealista_get_listing` | yes | `id` (digits). Returns the title, `operation`, `propertyType`, the approximate zone (`location`), `priceEur`, `pricePeriod`, `pricePerM2Eur`, `sizeM2` (built), `usableM2`, `rooms`, `bathrooms`, `floor`, the site's feature lists grouped as it groups them (`featureGroups`), the whole `description`, `agency` when a business advertises and `updatedAt` when the page says so. Cached 5 minutes |

Both tools return text written by advertisers, so each declares `thirdPartyData` and is left
unregistered until you allow it. Phone numbers and emails in descriptions are replaced by
`[redacted]`, and a private advertiser's name is never read. Descriptions are in English and
Spanish.

### The location slug

There is no place search (the site's autocomplete is under `/ajax/`, which `robots.txt`
disallows). The `location` is the part of a search URL after `/alquiler-viviendas/` or
`/venta-viviendas/`: `madrid-madrid`, `barcelona-barcelona`, `valencia-valencia`, or a district
as two segments, `valencia/benimaclet`. Open a search on idealista.com and copy that part of the
address. It is validated before any request: lowercase letters, digits and hyphens, with a slash
between segments, no leading slash, no `..`, and no segment that is a filter or a page.

### Filters

The site's search URLs carry filters in one segment, `con-` followed by comma-joined tokens, and
the page as `pagina-N.htm` after it. These were read from the links of the captured pages:

| Input | URL token |
| --- | --- |
| `maxPrice` | `precio-hasta_<euros>` |
| `minPrice` | `precio-desde_<euros>` |
| `minSize` | `metros-cuadrados-mas-de_<m²>` |
| `bedrooms` 1, 2, 3 | `de-un-dormitorio`, `de-dos-dormitorios`, `de-tres-dormitorios` |
| `bedrooms` 4 | `de-cuatro-cinco-habitaciones-o-mas` |
| `page` N (2 and on) | `pagina-N.htm` |

For example `/alquiler-viviendas/madrid-madrid/con-precio-hasta_1500,de-dos-dormitorios/pagina-2.htm`.
Tokens are written in the order price up to, price from, size, bedrooms. Every other filter the
site offers (type of home, features, conditions, ordering) is left out on purpose.

## How a call runs

One page of the browser, closed afterwards, and one GET per call:

1. Open `https://www.idealista.com/`. A landing on another host, or on a `captcha-delivery` URL,
   is the human check.
2. A same-origin `GET` with `accept: text/html` of the search path or of `/inmueble/<id>/`.
3. The HTML is read with small, careful extractors and no DOM dependency (an adapter may depend
   on `@pontix/core` alone). A search page is a list of `<article data-element-id="...">` cards;
   the match total is the number its `<h1>` starts with; a listing page has its title, price,
   feature lists and description in known blocks. The `var config` script on a listing page holds
   only interface flags, so nothing is read from it.

## Errors

| Situation | Error |
| --- | --- |
| No browser configured | `not_supported` |
| The check page, or an HTML answer that is a DataDome or Cloudflare block | `human_check_required` |
| HTTP 429 | `rate_limited` |
| A results page with no cards that does not say nothing matched, or a page that lost its title or price | `upstream_changed` |
| HTTP 5xx, a non-HTML answer, or a 403 that is not recognisably a block | `upstream_unavailable` |
| HTTP 404 or 410 (the place slug or the listing id does not exist, or the listing is offline), a malformed slug or id, or a price range with `minPrice` above `maxPrice` | `invalid_input` |

## What is not confirmed

- The wording of a search with no results: an empty search is recognised only when the `<h1>`
  counts zero. Any other page without cards is `upstream_changed`.
- Arbitrary filter values: the site's links offer steps (prices every 50 to 500 EUR, sizes of 40,
  60, 80...). The syntax is confirmed; whether a value between two steps is accepted is not.
- The order of three or more filter tokens in one segment, and combining a bedroom group with the
  others.
- A listing's `Anuncio actualizado ...` text (`updatedAt`) was not in the captured page, and how
  the page names a business advertiser. Both are read when present and left out otherwise.
- The captured pages never mentioned DataDome or Cloudflare; the block-page signatures come from
  those services' usual pages, not from a capture.

Not offered: sign-in, favourites, contacting an advertiser, photos and place search.
