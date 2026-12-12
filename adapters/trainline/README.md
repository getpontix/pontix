# @pontix/adapter-trainline

Finds [Trainline](https://www.thetrainline.com) places and compares the train journeys
between two of them on a date, across Renfe, iryo, Ouigo and the other carriers Trainline
sells, with every fare and its price, as a visitor to thetrainline.com sees them.

- Category: `transport`, country `ES`.
- Source kind: `private_api`, reached through a real browser. The data comes from the calls
  the site's own pages make to its own `/api/` paths, which are undocumented, so they can break without warning.
- Access: anonymous and read-only. No account, no sign-in, no credential.
- Field names confirmed 2026-12-12 against the live site, from a real browser. Not yet
  confirmed live: the exact `connections` list of the station search (see below), the
  `limited` fare flag beyond one case, journeys with more than one leg, and searches for more
  than one adult.

## It needs a real browser, and may ask you to pass a check

thetrainline.com is protected by DataDome. A visit through the Pontix browser usually loads
the site, but DataDome sometimes answers a request with an interstitial, or sends the page to
its own check, which only a person may pass. Pontix does not click or solve anything and does
not hide that its browser is automated. **You** pass the check, by hand:

1. A call that meets the check fails with `human_check_required`, and the panel shows a notice
   on the Trainline card.
2. **Confirm you're human** opens Trainline in the Pontix browser (the window the viewer
   shows). You pass the check; the page closes by itself and the notice goes away.
3. The connector's calls run in that same browser, so they carry the cookie your pass
   earned (`datadome`).

This needs the compose `browser` service through `PONTIX_LOGIN_CDP_URL`. With none, every
tool answers `not_supported`. When the check comes back, the connector stops with
`human_check_required` again and the panel asks again; it never tries to get past it. See the
[adapter guide](../../docs/adapter-guide.md#when-the-site-shows-a-human-check).

## Policy

Per [docs/legal.md](../../docs/legal.md), the connector may run its data calls in a real
browser for your own low-volume use, and you may pass a site's human check yourself. It
navigates and fetches what the site's own page could fetch; it never forges or replays a
token, copies cookies out of the browser, spoofs a fingerprint, or clicks or solves a
challenge. The account and IP risk is yours, and Trainline's terms may forbid automated
access even so: read them before you connect. Keep it personal and occasional.

## Credentials

None. The connector declares no credential field.

## Tools

| Tool | Read-only | What it does |
| --- | --- | --- |
| `trainline_search_stations` | yes | `query` and optional `limit` (default 10, at most 50). Returns id (Trainline's location urn), name, type (`city` stands for all its stations, `station` is one) and country. Cached 1 hour |
| `trainline_search_journeys` | yes | `originId` and `destinationId` (the urn, or just its number), `date` (`YYYY-MM-DD`), `time` (`HH:MM`, earliest departure, default `00:00`) and `adults` (1 to 8, default 1). One way. Returns each journey with its `index`, departure and arrival date and time (local), stations, carriers (iryo's company, called ILSA in Trainline's data, is named `iryo`), train numbers, changes, duration, whether it can be booked, and every fare (name, price in euros, cheapest first, whether few seats are left), plus the cheapest price and, once, what each fare includes. Cached 5 minutes |

No tool returns data about other people, so none needs the third-party opt-in. Descriptions
are in English and Spanish.

**Prices are Trainline's.** They can differ from the carrier's own site, and Trainline may add
a booking fee at checkout that the search does not show. Compare fares here, then check the
carrier before you buy.

## How a search runs

One page of the browser, closed afterwards, and never more than two POSTs per call:

1. Open `https://www.thetrainline.com/es`. A landing on another host, or on a
   `captcha-delivery` URL, is the human check.
2. Stations: `GET /api/locations-search/v2/search?locale=es-es&searchTerm=…` plus the
   `connections` the site's own request carries (kept in one constant, `LOCATION_CONNECTIONS`,
   because a plain `locale` and `searchTerm` was refused with 400 when probed). The list mirrors
   the site's request and has to be checked live. The `limit` is applied here, not upstream.
3. Journeys: `POST /api/journey-search/` with the body the site's results page sends: one adult
   per traveller (aged 30 on the travel date), one way, `departAfter` the given time.
4. DataDome often answers the first requests of a visit with `403 { "url": "https://geo.captcha-delivery.com/interstitial/…" }`,
   which only the site's own scripts clear. On that answer the connector closes the page, opens
   the site's own results page for the same search (whose scripts run the interstitial as they do
   for a person) and posts once more from there. A second interstitial is `human_check_required`.
   Nothing is solved, clicked or copied.

A journey is one row of the answer; its fares are the alternatives of its section. A journey
sold as several tickets (several sections) carries one fare, the cheapest of each added up.

## Errors

| Situation | Error |
| --- | --- |
| No browser configured | `not_supported` |
| The check page, the DataDome interstitial twice, or an HTML answer (below 500) where JSON belongs | `human_check_required` |
| HTTP 429 | `rate_limited` |
| JSON that no longer has the shape this connector reads | `upstream_changed` |
| Any other non-2xx, an HTML 5xx, or a non-JSON answer that is not HTML | `upstream_unavailable` |
| A malformed id, time or date, or a date that does not exist | `invalid_input` |

Not offered: sign-in, your trips, railcards, return journeys, other passenger types and buying.
