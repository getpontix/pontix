# @pontix/adapter-renfe

Finds [Renfe](https://www.renfe.com) stations, the trains between two stations on
a date, the live status of a train and the current service alerts. It reads the
open data Renfe publishes on [data.renfe.com](https://data.renfe.com); nothing
here touches the signed-in website.

- Category: `transport`, country `ES`.
- Source kind: `official_api` — published open data from the operator itself.
- Access: anonymous and read-only. No account, no sign-in, no cookies.
- Field names confirmed 2026-12-10, anonymously, against the live archive and feeds.

## Data and licence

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
| `renfe_train_status` | yes | Works: a `tripId` (or a train number). On time, late or early, delay in minutes, expected times at the next stops in local time and, when published, the position |
| `renfe_service_alerts` | yes | Works: current alerts, newest first, optionally filtered by words |

No tool returns data about other people, so none needs the third-party opt-in.
Descriptions are in English and Spanish.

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

- **Fares and your own trips are not offered.** Neither is in the open data. The
  only way to them is the signed-in website, behind a login and bot protection,
  and Pontix does not get around either.
- **No Cercanías (commuter) timetable.** Its archive is 16 MB and unpacks to
  about 280 MB of stop times, too much to keep in memory. Cercanías trains do
  appear in the real-time feeds and in the alerts, but their stops have no names
  here and `renfe_search_trips` does not list them.
- **No seat availability and no booking.** Scheduled times only.
- **Service day, not calendar day.** `renfe_search_trips` lists the trains whose
  service day is the date asked. A train that left the evening before and runs
  past midnight is listed under the day it left.
- **Real-time covers trains running now or about to leave.** A train on another
  day is "not found". Long-distance trains rarely have a position.
- **A delay of more than twelve hours is dropped.** Renfe's commuter feed has
  been seen reporting almost exactly a day early for trains on time.
- The timetable covers about ten months ahead (to 2027-09-29 when this was
  confirmed); a later date is answered with the span that is published.
