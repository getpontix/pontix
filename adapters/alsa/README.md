# @pontix/adapter-alsa

Finds [ALSA](https://www.alsa.es) bus stations, the coach journeys between two
stations on a date with their fares, and the fare packages of a journey, as a
visitor to alsa.es sees them.

- Category: `transport`, country `ES`.
- Source kind: `private_api`, reached through a real browser. The data comes from the site's own,
  undocumented portal calls, so it can break without warning.
- Access: anonymous and read-only. No account, no sign-in, no credential.
- Field names confirmed 2026-12-11 against the live site, from a real browser.

## It needs a real browser

alsa.es sits behind bot protection: a plain request gets a JavaScript challenge
page, not data. This connector therefore runs every call as a same-origin `fetch`
inside a page of a **real browser** that loads the site and runs its JavaScript as
it does for a person (`context.browser`, declared as `browserOrigins:
["https://www.alsa.es"]`).

Configure one of:

- the compose `browser` service, through `PONTIX_LOGIN_CDP_URL`, or
- a local Google Chrome (or Chromium named by `PONTIX_LOGIN_BROWSER`) that the
  process can start, with `playwright-core` installed.

With none, every tool answers `not_supported` and says so. See the
[adapter guide](../../docs/adapter-guide.md#when-the-site-only-answers-a-real-browser).

## Policy

Per [docs/legal.md](../../docs/legal.md), a connector may run its data calls in a
real browser for your own low-volume use. That is all this does: it navigates and
fetches what the page itself could fetch. It never forges or replays an anti-bot
token, copies cookies out of the browser, hides that the browser is automated or
solves a challenge. A challenge page that the browser does not pass is reported
as `upstream_unavailable`, not worked around. The account and IP risk is yours,
and ALSA's terms may forbid automated access even so: read them before you
connect. Keep it personal and occasional; the connector sends the fewest
requests it can (a search is three, a station list one, both cached or short).

## Credentials

None. The connector declares no credential field.

## Tools

| Tool | Read-only | What it does |
| --- | --- | --- |
| `alsa_search_stations` | yes | `query` (every word must match, any case, accents ignored) and optional `originId`. Without `originId` it searches every origin; with it, only the destinations reachable from that origin. Returns id, name, province and, for a city with several stops, its `stops`. Station lists are the full ones (not only the usual stations of a visitor with history), and are kept 24 hours when not empty |
| `alsa_search_journeys` | yes | `originId`, `destinationId`, `date` (`YYYY-MM-DD`) and `adults` (default 1). One way. Returns each journey with its `index`, departure and arrival date and time, line, service types, transfers, duration, night bus, wifi, whether it can be booked, and every fare (name, what it allows, price in euros), plus the cheapest price. Cached 5 minutes |
| `alsa_get_fare_packages` | yes | The same search fields plus `journeyIndex` from the journey list. Returns the packages (extras such as free changes, seat choice, luggage): id, name, price, usual price, recommended, enabled, what it includes and its conditions as plain text. Cached 5 minutes |

A journey list and its fare packages need the same search: the site keeps one
search per browser session, so `alsa_get_fare_packages` runs the search again
before it asks for the packages of a journey.

No tool returns data about other people, so none needs the third-party opt-in.
Descriptions are in English and Spanish.

## How a search runs

One page of the browser, closed afterwards, with these requests on `alsa.es`:

1. `GET /` and read the page's CSRF token (`Liferay.authToken`).
2. `GET /checkout?...SearchJourneysAction...` which stores the search in the site's
   session (the HTML answer is only checked for status 200).
3. `GET /checkout?...GetJourneyListResource` (JSON). For the packages of one journey,
   `GetPackageFaresResource` follows it: the site answers an empty body unless the
   journey list was fetched first in the same session.

Station lists are `GET /home?...GetOriginsResourceCommand` and
`GetDestinationsResourceCommand`. The origins answer is JSON labelled
`application/text`, so the content type is not checked.

## Errors

| Situation | Error |
| --- | --- |
| No browser configured | `not_supported` |
| HTTP 429 | `rate_limited` |
| Any other non-200, a challenge page, or an answer that is not JSON | `upstream_unavailable` |
| JSON that no longer has the shape this connector reads | `upstream_changed` |
| A malformed id or date, or a date that does not exist | `invalid_input` |

Not offered: sign-in, your tickets, return journeys, other passenger types,
promo codes and buying.
