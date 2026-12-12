# @pontix/adapter-iryo

Finds [iryo](https://iryo.eu) train stations and the high-speed train journeys between
two stations on a date, with every fare and its price, as a visitor to iryo.eu sees them.

- Category: `transport`, country `ES`.
- Source kind: `private_api`, reached through a real browser. The data comes from the calls
  the site's own pages make to `api.iryo.eu`, which are undocumented, so they can break without warning.
- Access: anonymous and read-only. No account, no sign-in, no credential.
- Field names confirmed 2026-12-11 against the live site, from a real browser after the owner passed the check.

## It needs a real browser, and you pass a check once

iryo.eu sends an automated browser to a Cloudflare page with a "Verify you are human"
box. Pontix does not click it, solve it or hide that its browser is automated. **You**
pass it, once, by hand:

1. A call with no pass yet fails with `human_check_required`, and the panel shows a
   notice on the iryo card.
2. **Confirm you're human** opens iryo's check page in the Pontix browser (the window the
   viewer shows). You tick the box; the page closes by itself and the notice goes away.
3. The connector's calls run in that same browser, so they carry the cookie your pass
   earned (`cf_clearance`).

This needs the compose `browser` service through `PONTIX_LOGIN_CDP_URL`. With none, every
tool answers `not_supported`. When the check comes back, the connector stops with
`human_check_required` again and the panel asks again; it never tries to get past it.
Known limit: the browser's profile is memory-only, so restarting the browser container
asks you again. See the
[adapter guide](../../docs/adapter-guide.md#when-the-site-shows-a-human-check).

## Policy

Per [docs/legal.md](../../docs/legal.md), the connector may run its data calls in a real
browser for your own low-volume use, and you may pass a site's human check yourself. It
navigates and fetches what the site's own page could fetch; it never forges or replays a
token, copies cookies out of the browser, spoofs a fingerprint, or clicks or solves a
challenge. The account and IP risk is yours, and iryo's terms may forbid automated access
even so: read them before you connect. Keep it personal and occasional.

## Credentials

None. The connector declares no credential field. The API key it sends is the public one
iryo's own page hands every visitor in its configuration; it is read on each call, used for
that call's requests and never returned, logged or put in an error.

## Tools

| Tool | Read-only | What it does |
| --- | --- | --- |
| `iryo_search_stations` | yes | `query` (every word must match name, city or short code, any case, accents ignored) and optional `limit`. Returns id (iryo's station code), name, city and, for an "all stations" group such as Madrid, the stations it covers. The full list is kept 24 hours when not empty |
| `iryo_search_journeys` | yes | `originId`, `destinationId`, `date` (`YYYY-MM-DD`) and `adults` (1 to 8, default 1). One way. Returns each journey with its `index`, departure and arrival date and time (local), stations, train numbers, transfers, duration, whether it can be booked, and every fare (family, name, price in euros), plus the cheapest price and, once, what each fare includes. Cached 5 minutes |

No tool returns data about other people, so none needs the third-party opt-in. Descriptions
are in English and Spanish.

## How a search runs

One page of the browser, closed afterwards. It opens `https://iryo.eu/es/home`; a landing on
a `/challenge` path is the human check. Then, in that page:

1. `GET /assets/properties/config.json` (same origin) and read the public API key (`apiManager`).
2. `GET https://api.iryo.eu/b2c/support/stations` unless the list is cached.
3. `GET https://api.iryo.eu/b2c/config/sales-channel` for the session's `cfgToken`.
4. `POST https://api.iryo.eu/b2c/availability/search` with the stations, date and one adult
   passenger per traveller.

The API calls are cross-origin fetches made by the page, which the browser contract allows
for another declared origin, and carry the key as `Ocp-Apim-Subscription-Key`.

Not read: `b2c/support/routes` (which station pairs exist) holds circulation periods, not
destinations, so there is no "reachable destinations" tool.

## Errors

| Situation | Error |
| --- | --- |
| No browser configured | `not_supported` |
| The check page, or an HTML answer where JSON belongs | `human_check_required` |
| HTTP 429 | `rate_limited` |
| HTTP 401 (the key moved), JSON that no longer has the shape this connector reads | `upstream_changed` |
| Any other non-2xx, or a non-JSON answer that is not HTML | `upstream_unavailable` |
| A malformed id or date, or a date that does not exist | `invalid_input` |

Not offered: sign-in, your trips, return journeys, other passenger types, discounts and
buying.
