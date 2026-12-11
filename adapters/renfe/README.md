# @pontix/adapter-renfe

Finds [Renfe](https://www.renfe.com) stations, the trains between two stations on
a date, their prices, the live status of a train and the current service alerts.
Timetables, status and alerts come from the open data Renfe publishes on
[data.renfe.com](https://data.renfe.com). Prices come from Renfe's public sales
site, read as a visitor with no account reads it; nothing here touches the
signed-in website.

- Category: `transport`, country `ES`.
- Source kind: `private_api`. The open data is published and stable; fares come from
  the sales site's own, undocumented calls, so the connector is labelled by the
  less stable of its two sources and can break without warning.
- Access: anonymous and read-only. No account, no sign-in. The open-data tools use
  no cookies; `renfe_search_fares` keeps the sales site's cookies in memory for
  one search and drops them.
- Field names confirmed 2026-12-10, anonymously, against the live archive, feeds
  and sales site.

## Data and licence

Fares are the exception to what follows: they are not open data. They come from
the sales site and carry their own line, `Data: Renfe sales site (venta.renfe.com)`;
see [Fares](#fares-renfe_search_fares).

**Data: Renfe (CC BY 4.0).** The timetable and the real-time feeds are published
by Renfe Operadora under the
[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/)
licence, which asks for attribution. Every tool result carries `attribution:
"Data: Renfe (CC BY 4.0)"` and every tool description says it, so a client that
shows the result shows the credit. Pontix modifies nothing and redistributes
nothing: it reads the files on demand and answers questions about them.

| Data | Where |
| --- | --- |
| Timetable (GTFS), long distance, high speed, medium distance | `https://ssl.renfe.com/gtransit/Fichero_AV_LD/google_transit.zip` |
| Trip updates (delays) | `https://gtfsrt.renfe.com/trip_updates.json` and `trip_updates_LD.json` |
| Vehicle positions | `https://gtfsrt.renfe.com/vehicle_positions.json` |
| Service alerts | `https://gtfsrt.renfe.com/alerts.json` |

## Credentials

None. The connector declares no credential field, so there is nothing to set.

## Tools

| Tool | Read-only | State |
| --- | --- | --- |
| `renfe_search_stations` | yes | Works: `query` (every word must be in the name, any case, accents ignored) and `limit`. Returns id and name, and the total |
| `renfe_search_trips` | yes | Works: `origin`, `destination` (a station id or a name; a city such as `Madrid` covers all its stations) and `date` (`YYYY-MM-DD`). Returns each train with `tripId`, train number, service, departure and arrival, duration and where it is heading. Earliest first |
| `renfe_search_fares` | yes | Works: `origin`, `destination` (a station id or a name; `Madrid` alone searches all its stations, any other city must be one station), `date` (`YYYY-MM-DD`, today or later) and `limit`. One adult, one way. Returns each train with departure and arrival, duration, whether it is direct, the train types, whether it is available, the cheapest price and every fare (name, price in euros, conditions). Cached for 5 minutes |
| `renfe_train_status` | yes | Works: a `tripId` (or a train number). On time, late or early, delay in minutes, expected times at the next stops in local time and, when published, the position |
| `renfe_service_alerts` | yes | Works: current alerts, newest first, optionally filtered by words |

No tool returns data about other people, so none needs the third-party opt-in.
Descriptions are in English and Spanish.

## Fares (`renfe_search_fares`)

One search is one anonymous session on `https://venta.renfe.com`, the site anyone
reaches from renfe.com to buy a ticket: the home page (cookies), a DWR call for a
script session id, the search form (which redirects to the results page) and the
DWR call that lists the trains with their prices. Nothing is sent that a browser
without an account would not send, the cookies live in memory for that one search,
and one call is one search: no retries.

- **Station codes.** The sales site uses the same numeric codes as the GTFS stop
  ids (Santander `14223`, Madrid-Chamartín `17000`), so stations are resolved from
  the timetable. A city that stands for several stations is searched as one only
  for `Madrid` (`MADRI`, the one city code seen in a real search); for any other
  city the tool asks for one station and lists the candidates. A code is never
  guessed.
- **The DWR reply** is a script whose value is a JavaScript object literal.
  `src/dwr.ts` is a small recursive-descent reader for that literal. It never uses
  `eval`, `Function` or `vm`: anything that is not a plain literal is an error.
- **A waiting queue.** If Renfe puts the sales site behind a waiting room
  (Queue-it: a redirect off `venta.renfe.com` to `queue-it.net`, or its headers),
  the tool says so ("Renfe has a waiting queue active right now ... try again
  later") and stops. It does not wait in the queue, retry, or touch queue tokens.
  A `401`/`403` is reported the same way and is not worked around either. The
  queue scripts that the home page may include do not count as a queue; only a
  redirect or a response that says so does.
- **What a result is.** A snapshot of one adult, one way, with the prices the site
  shows a visitor. Prices change with demand, hence the 5-minute cache. Fares that
  depend on a profile (large family, discount cards, children) are not offered.
- **`User-Agent`.** The sales site needs an ordinary browser one; nothing else is
  disguised.

## How it works

- The timetable is a 0.7 MB ZIP. Adapters may depend on nothing but
  `@pontix/core`, and core has no archive reader, so `src/zip.ts` reads the
  central directory and inflates the few members it needs with `node:zlib`, which
  is part of Node and not a dependency. It refuses encryption, ZIP64 and any
  compression other than stored or DEFLATE, and caps every inflated file.
- The parsed timetable lives in memory (about 80 MB of heap, measured) and is
  kept for 24 hours. If a refresh fails, the previous copy is served. Only the
  columns the tools use are kept.
- The real-time feeds are cached for 30 seconds and shared between concurrent
  callers.
- Times are GTFS times: hours may pass 24 for a train that arrives after midnight.
  They are shown as local `HH:MM`, with `(+1d)` after midnight.

## Limits, said plainly

- **Your own trips are not offered**, and neither is buying. They need the
  signed-in website, behind a login and bot protection, and this connector does
  not log in for you or defeat the protection. Fares are one-way, for one adult, from the public sales site; no
  return trips, no discount profiles, no seat choice.
- **No Cercanías (commuter) timetable.** Its archive is 16 MB and unpacks to
  about 280 MB of stop times, too much to keep in memory. Cercanías trains do
  appear in the real-time feeds and in the alerts, but their stops have no names
  here and `renfe_search_trips` does not list them.
- **No seat availability and no booking.** `available` says whether a fare is on
  sale, not how many seats are left. The other tools return scheduled times only.
- **Service day, not calendar day.** `renfe_search_trips` lists the trains whose
  service day is the date asked. A train that left the evening before and runs
  past midnight is listed under the day it left.
- **Real-time covers trains running now or about to leave.** A train on another
  day is "not found". Long-distance trains rarely have a position.
- **A delay of more than twelve hours is dropped.** Renfe's commuter feed has
  been seen reporting almost exactly a day early for trains on time.
- The timetable covers about ten months ahead (to 2027-09-29 when this was
  confirmed); a later date is answered with the span that is published.
