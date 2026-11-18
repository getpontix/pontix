# Wallapop search and listing detail

## Objective

Replace the two `not_supported` stubs in `@pontix/adapter-wallapop`
(`wallapop_search_listings`, `wallapop_get_listing`) with real tools built from a
live capture, so a member can ask "find X near me" and get real listings.

## Problem and why

The panel lists both tools as if they worked; a real request ("PS5 13.60 near
Santander") hit `not_supported`. The answer had to be produced by hand against
the public API.

## Evidence (live capture, 2026-11-18, es.wallapop.com via Proxyman)

- Search: `GET https://api.wallapop.com/api/v3/search/section` with
  `keywords, latitude, longitude, order_by (most_relevance | closest),
  search_country=ES, search_section=organic_search_results,
  section_type=keyword_search, source`. Answers 200 **anonymously** (no bearer)
  with `origin`/`referer: https://es.wallapop.com` and `x-deviceos: 0`.
  Response `{ data: { section: { items[] } }, meta: { next_page } }`; `next_page`
  is an opaque JWT cursor. Item keys: `id, user_id, title, description,
  category_id, price{amount,currency}, images[], location{latitude, longitude,
  postal_code, city, region, region2, country_code}, reserved{flag},
  shipping{item_is_shippable, user_allows_shipping}, web_slug, created_at,
  modified_at, has_warranty, is_refurbished, ...`.
- Detail: `GET /api/v3/items/{id}` → `title{original}, description{original}?,
  price{cash{amount,currency}}, location{..., approximated}, shipping, user,
  share_url, slug, characteristics, counters, modified_date, ...`.
- Price filters were not exercised in the capture.

## Scope

- In: both tools, mappers, shapes, scrubbed fixtures, tests, adapter README.
- Out: favourites (POST/DELETE favorite, seen in the capture), any write.

## Constraints

- Read-only. Listings are third-party data (other people's ads).
- Fixtures scrubbed per `adapters/duin/src/__fixtures__/README.md` conventions.
- TDD: off for this repo; tests accompany each work unit.
  Runner: `pnpm --filter @pontix/adapter-wallapop test`.
- Delivery strategy: `ask-on-risk`; forecast under ~400 authored lines plus
  fixtures.

## Tasks

- [x] T1 `search_listings` real implementation (route: delegated direct, writer
  trigger: 2+ non-trivial files).
- [x] T2 `get_listing` real implementation (same writer).
- [x] T3 Live verification of both tools against the real API (built tools,
  anonymous client; not yet through the MCP server, which needs
  `--allow-third-party-data` to expose them).

- [x] T4 Data minimization (owner decision 2026-11-18; route: delegated direct,
  writer trigger: 2+ non-trivial files). Drop `sellerId`, `latitude`,
  `longitude` and `postalCode` from every output; keep `distanceKm` (rounded
  to 0.1 km, computed in the adapter); redact phone numbers and emails in
  seller descriptions with `[redacted]`; narrow `thirdPartyData` to
  `["ad text written by sellers"]` on both tools.

## Acceptance

- Search near given coordinates returns mapped listings with distance-relevant
  fields (city, region, `distanceKm`; no coordinates, postal code or seller id),
  price, reserved, shipping, url; `closest` order is available; paging is
  exposed honestly.
- Descriptions and titles have phone numbers and emails replaced by
  `[redacted]`; `thirdPartyData` is exactly `["ad text written by sellers"]`.
- `get_listing` returns the detail of an id from search.
- Adapter tests, typecheck and build pass; live run returns real data.

## Progress

- 2026-11-18: capture done, branch `feat/wallapop-search` from `main`.
- 2026-11-18: T1-T3 done in one work unit (search and detail share
  `listings.ts`). Decisions: anonymous `publicHttp` client (no token spend or
  rotation for public reads); `orderBy` defaults to `closest` with coordinates;
  `min_sale_price`/`max_sale_price` confirmed live and sent upstream; paging via
  `next_page` cursor confirmed live; both tools declare `thirdPartyData`, so the
  runtime gates them behind `--allow-third-party-data`. Evidence: adapter tests
  79 passed, typecheck and build clean, cli tests 163 passed (writer), live run
  from Santander returned the 620 EUR Bilbao 13.60 listing at 73.9 km and its
  detail. Size: ~970 authored lines plus 505 fixture lines; one coherent unit,
  most of it tests. Known gaps: last-page shape assumed (no `next_page`); no
  real reserved listing seen; `closest` ordering mixes loose keyword matches.

- 2026-11-18: T4 done. `sellerId`, `latitude`, `longitude`, `postalCode` and
  `locationApproximated` are gone from both tools; search keeps `distanceKm`
  (haversine, 0.1 km) with upstream coordinates read only internally.
  `get_listing` takes no search centre, so it has no distance, and
  `locationApproximated` was removed because it only qualified the dropped
  coordinates. `redactContacts` (src/listings.ts) is applied to titles and
  descriptions in both tools, before the 300-character cut in search.
  Evidence: adapter tests 95 passed, typecheck and build clean.

- 2026-11-18: T4 committed as `0d9451d`; parent spot check: adapter tests 95
  passed. RDD assess (base `27a2808`, committed-only): risk medium,
  `review_due` false (`under_budget`, 220 changed lines); stays pending in the
  slice.

## Next step

Owner decides whether to start `pontix serve` with `--allow-third-party-data`.
