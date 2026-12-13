# @pontix/adapter-fotocasa

Searches homes for rent or for sale on [Fotocasa](https://www.fotocasa.es) in a place, with price,
size and room filters, and reads one listing, as a visitor to fotocasa.es sees them.

- Category: `marketplace`, country `ES`.
- Source kind: `private_api`. The data is the JSON each of the site's own pages embeds
  (`<script type="application/json" id="__initial_props__">`); it is not a documented API and can
  change without warning.
- Access: anonymous and read-only. No account, no sign-in, no credential.
- **Plain HTTP, no browser.** Unlike idealista, the site answered every request with a normal page
  (no challenge, no human check) when it said who it was and which language it reads. The connector
  goes through the shared HTTP client (rate limit, bounded retries, timeout) and identifies itself
  as `pontix-fotocasa`; it does not pass for a browser.
- Pages confirmed 2026-12-13 against the live site: a rental search (Madrid, with price and room
  filters, a district, and page 2), a sale search (Valencia) and two listings (one rental, one sale).

## Policy

Only `/es/` listing and detail pages are requested, which the site's `robots.txt` allows for every
client. `/buscar/` and the internal gateways (including the place autocomplete) are never used.
The connector never forges or replays a token and never sends a cookie. The site's terms may forbid
automated access even so: read them before you connect, and keep it personal and occasional. One
page is read per call.

## Credentials

None. The connector declares no credential field.

## Tools

| Tool | Read-only | What it does |
| --- | --- | --- |
| `fotocasa_search_listings` | yes | `operation` (`rent` or `sale`), `location` (the place slug), optional `zone` (default `todas-las-zonas`), `minPrice`, `maxPrice` (euros, per month when renting), `minSize` (m²), `minRooms` (a minimum: 2 means two or more) and `page` (1 to 60, default 1, 30 listings each). Returns the match `total`, the page, whether there is a next page, the number of listings left out as unreadable (`skipped`), the cheapest listing of the page and, per listing: `id`, `url`, `propertyType`, `propertySubtype`, `priceEur`, `pricePeriod` (`month` or null), `sizeM2`, `rooms`, `bathrooms`, `location`, `district`, `neighborhood`, `municipality`, `zipCode`, approximate `latitude`/`longitude`, `features` (the card's amenity keys), `temporary`, a short `description`, `published` and `agency` when a business advertises. Cached 5 minutes |
| `fotocasa_get_listing` | yes | `id` (digits) and optional `operation` (`rent` or `sale`). Returns the title, `operation`, type, the approximate place (`street` as the page shows it, `neighborhood`, `district`, `municipality`, `province`) with coordinates, `priceEur`, `pricePeriod`, `sizeM2`, `rooms`, `bathrooms`, `floor`, `antiquity`, `conservation`, `orientation`, `elevator`, `furnished`, `extras`, the whole `description`, `published` and `agency` when a business advertises. Cached 5 minutes |

Both tools return text written by advertisers, so each declares `thirdPartyData` and is left
unregistered until you allow it. Phone numbers and emails in descriptions are replaced by
`[redacted]`; a phone number or email the site sends is never returned in any field. An advertiser
is named only when the site says it is a business (`professional`); a private person's name is
never read. Descriptions are in English and Spanish.

### The place slugs

There is no place search: the autocomplete is an internal gateway, and its request shape is not
public. `location` and `zone` are the two segments after `/es/alquiler/viviendas/` or
`/es/comprar/viviendas/` in a search URL on fotocasa.es:

| Search URL | `location` | `zone` |
| --- | --- | --- |
| `/es/alquiler/viviendas/madrid-capital/todas-las-zonas/l` | `madrid-capital` | `todas-las-zonas` (the default) |
| `/es/alquiler/viviendas/madrid-capital/chamberi/l` | `madrid-capital` | `chamberi` |
| `/es/comprar/viviendas/valencia-capital/todas-las-zonas/l` | `valencia-capital` | `todas-las-zonas` |

Each is validated before any request: lowercase letters, digits and single hyphens, no slash, no
`..`, nothing that could add a query or a segment. A slug the site does not know answers 404, which
is `invalid_input`.

### Filters

Confirmed on live pages by reading back the parameters the site echoes and the results it returns:

| Input | URL |
| --- | --- |
| `minPrice`, `maxPrice` | `?minPrice=<euros>&maxPrice=<euros>` |
| `minSize` | `?minSurface=<m²>` |
| `minRooms` | `?minRooms=<n>` (a minimum: `minRooms=2` also returns 3-bedroom homes) |
| `page` N (2 and on) | `/l/N` after the zone, before the query string |

For example `/es/alquiler/viviendas/madrid-capital/chamberi/l/2?minPrice=900&maxPrice=1500&minSurface=60`.
Every other filter the site offers (type of home, features, order) is left out on purpose.

## How a call runs

One request per call:

1. A `GET` of the search path, or of `/es/<alquiler|comprar>/vivienda/espana/anuncio/<id>/d` (the
   site ignores the place and slug in a detail path and redirects to the real ones).
2. The page's `__initial_props__` JSON is parsed. A search reads `initialSearch.result.realEstates`
   and `count`; the similar listings the site adds from other places (`adjacentRealEstates`) are
   never read. A listing reads `realEstateAdDetailEntityV2` and `realEstate`.
3. An id under the wrong operation is sent by the site to a search page (`?propertyNotFound`). So
   `get_listing` without `operation` tries rent and then sale (two requests for a sale); with it,
   one.

A card with no price, or a rate that is not monthly or a sale, is left out and counted in
`skipped`, so one odd listing never hides the rest of the page.

## Errors

| Situation | Error |
| --- | --- |
| HTTP 429 (after the shared client's own retries) | `rate_limited` |
| The embedded data is missing, is not JSON, lost a field the connector reads, or a page that should hold results holds none | `upstream_changed` |
| HTTP 5xx, a non-HTML answer, or a 401 or 403 (the site refusing) | `upstream_unavailable` |
| HTTP 404 or 410, an id under neither operation, a malformed slug or id, or `minPrice` above `maxPrice` | `invalid_input` |

## What is not confirmed

- Other periodicities: a monthly rent (`periodicityId` 3) and a sale (0) are the only rates seen.
  Any other is left out as unreadable rather than guessed.
- New-build promotions and the way their prices are shown: none appeared in the captures.
- The floor of a search card: the site sends a numeric code there, so it is not returned for search
  results; `get_listing` returns it as the page words it.
- Whether the site would one day block a client that identifies itself. It did not on 2026-12-13.

Not offered: sign-in, favourites, contacting an advertiser, photos and place search.
