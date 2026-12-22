# Connectors

What exists, what is proven, and what is still a guess. Generated from
`pontix inspect` and the panel's registry, and true as of **2026-09-08**.

## The one column that matters

**Field names confirmed** is not a formality. These services publish no schema,
and a captured request says nothing about the shape of the response — so an
unconfirmed connector has plausible field names and no evidence, and answers a
first call with `upstream_changed` about as often as not.

One `pontix capture <module>` run against a real account settles it, and the
connector declares the date. Absent means the maintainer has not published one.

You do not need the terminal to settle it for your own install. For a connector
without a published date, the panel runs the same read-only capture when your
account passes **Test the connection** (or signs in from the browser) and keeps
the outcome on your machine: the card then says the field names were confirmed
with your account, or names the tool that did not match. That is a fact about
your install; it never changes what the connector itself declares. Sources that
publish a schema (an official API, an export you made yourself) are not flagged.

## Installed

Confirmed connectors come first, then the ones nobody has run, so a reader meets
the evidence before the guesses.

### `mercadona` — supermarket account and orders

| | |
| --- | --- |
| Source | `private_api` |
| Category | `supermarket` |
| Country | `ES` |
| **Field names confirmed** | **no. Every name is a plausible guess with no evidence behind it.** |
| Base | `https://tienda.mercadona.es` |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `get_customer` | your name, email, postal code | — |
| `list_orders` | order id, date, status, total, item count | — |
| `search_products` | products of your warehouse: id, name, packaging, prices, availability | — |
| `get_cart` | your cart: lines, quantities, total | — |
| `add_to_cart` | **writes**: sets one product's line in your cart to an exact quantity; never orders or pays | `--allow-writes` |
| `remove_from_cart` | **writes**: removes one product's line from your cart; never orders or pays | `--allow-writes` |

Credentials: `PONTIX_MERCADONA_REFRESH_TOKEN` and
`PONTIX_MERCADONA_BASE_URL` (optional). There is no email or password: the
storefront's password login sends a reCAPTCHA token only a browser can mint, so
the session is a refresh token obtained by signing in once in a browser, and
`POST /auth/tokens/ { refresh_token }` keeps it alive (field names confirmed
from the storefront's web bundle, v10255, 2026-11-26).

The token endpoint's field names are confirmed; the **data mappers
have never met a response**: both fixtures are `*.hypothesis.json`, and each
field still carries a list of candidate spellings because nobody knows which one
is real.

It also asks for `from_start_date` using a **local** clock. Playtomic turned out
to publish UTC and that cost two defects; this is a different service and may
well have a different convention, so it is left alone rather than changed on an
assumption. **One capture run answers it.**

```bash
pontix capture mercadona --env-file <path>
pontix capture mercadona --env-file <path> --write
```

### `gcal` — Google Calendar

| | |
| --- | --- |
| Source | `official_api` — documented by Google; the only one in this project so far |
| Category | `calendar` |
| Country | none — Google Calendar is not national |
| **Field names confirmed** | **2026-11-11, against one live account, one calendar and one window** |
| Base | `https://www.googleapis.com/calendar/v3`, with tokens from `https://oauth2.googleapis.com` |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `gcal_list_events` | events on your primary calendar that overlap a window you name | — |
| `gcal_create_event` | **writes** one event to your primary calendar, and returns it | `--allow-writes` |
| `gcal_delete_event` | **writes**: deletes one event from your primary calendar; takes `id` and a `title` that must match the event's current title | `--allow-writes` |

Credentials: `PONTIX_GCAL_CLIENT_ID`, `PONTIX_GCAL_CLIENT_SECRET` and
`PONTIX_GCAL_REFRESH_TOKEN`. Pontix cannot ship an OAuth client: the
repository is public, so a committed secret would not be one. You create your own
Google Cloud project. A project left in "Testing" issues refresh tokens that
expire after 7 days, which is the failure you will actually hit.

Google publishes a schema, so this is not a guess in the way Mercadona's names
are, and a live run now backs it: `pontix capture gcal` ran on 2026-11-11, and
`capture --write` collapsed nothing because every candidate list already held
exactly one documented spelling. Scrubbed recordings of a real `events.list` and
a real `events.insert` response are committed. It is still one account, one
calendar, one window and one time zone. No recurring or `tentative` event was
recorded, so those paths are covered only by invented fixtures, and
`hangoutLink` and `conferenceData` were not observed, which is not the same as
never sent. `recurring` and `truncated` matched nothing in the capture because
the window had no recurring event and no second page; absence is the right
answer there. An all-day event's `end` is exclusive, confirmed by a round trip
through `gcal_create_event`; Google's reference still does not state it. See [../adapters/gcal/README.md](../adapters/gcal/README.md).

`gcal_create_event` was the first write tool in the project, and
`gcal_delete_event` is the first that destroys something. Both stay unregistered
unless `--allow-writes` is passed bare, as `--allow-writes=gcal`, or by tool name.
**`--allow-writes=gcal` grants both**, so an operator who wants a model to create
events but never delete them passes `--allow-writes=gcal_create_event`.

A deleted Google event is not destroyed: it becomes a tombstone with
`status: "cancelled"`, hidden from `gcal_list_events` but still readable by id
(measured 2026-11-11, one account, one calendar, one window). That is why
`outcome_unknown` is easier to settle for a delete than for a create; see
[../adapters/gcal/README.md](../adapters/gcal/README.md).

### `wallapop` — Wallapop

| | |
| --- | --- |
| Source | `private_api` — undocumented, expect breakage |
| Category | `marketplace` |
| Country | `ES` |
| **Field names confirmed** | **2026-11-16, one live account: the token response and `users/me`; 2026-11-18, anonymously: search and item detail** |
| Base | `https://api.wallapop.com`, with tokens from `https://accounts.wallapop.com` |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `get_profile` | your id, name, email, phone, public page slug and registration instant | — |
| `search_listings` | public ads for a text, price range and search centre: price, place, reserved, shipping, url, straight-line distance; paged | third-party data |
| `get_listing` | one ad in full (no seller id or coordinates) | third-party data |
| `list_favorites` | your saved ads, newest first (first page): price, seller, photo, shipping, url | third-party data |
| `add_favorite` | **writes**: saves one ad to your favourites by id | `--allow-writes` |
| `remove_favorite` | **writes**: removes one ad from your favourites by id | `--allow-writes` |

Credential: `PONTIX_WALLAPOP_REFRESH_TOKEN`, obtained with `pontix login
wallapop` (a browser sign-in; see the CLI README). Wallapop signs in through
Keycloak OIDC for its mobile app's public client, and `offline_access` makes the
refresh token non-expiring, so there is no browser at runtime. The package is
`private: true` and is discovered from a checkout of this repository, not
installed from npm. The two listing tools need no sign-in and go through a client
with no token, so reading ads never spends the refresh token. See
[../adapters/wallapop/README.md](../adapters/wallapop/README.md).

### `infojobs` — InfoJobs job offers

| | |
| --- | --- |
| Source | `private_api` — undocumented, expect breakage |
| Category | `jobs` |
| Country | `ES` |
| **Field names confirmed** | **2026-12-06, anonymously: search and offer detail** |
| Base | `https://www.infojobs.net` |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `search_offers` | public offers for a keyword, optionally in one province, onsite, hybrid or remote: company, city, salary when published, work-place, workday, contract, date, url, a short description; paged | third-party data |
| `get_offer` | one offer in full: requirements, skills, languages, experience, studies, vacancies and the whole description as text | third-party data |

No credential and no sign-in: both tools read the same public JSON the website's
own search page loads, with no cookies, one request per call. InfoJobs' developer
API was not usable, which is why this is a private API. Applying to an offer and
anything about your own account are not offered. See
[../adapters/infojobs/README.md](../adapters/infojobs/README.md).

### `renfe` — Renfe trains (open data and fares)

| | |
| --- | --- |
| Source | `private_api` — open data on data.renfe.com (CC BY 4.0) for timetables and status, and the sales site's own undocumented calls for fares |
| Category | `transport` |
| Country | `ES` |
| **Field names confirmed** | **2026-12-10, anonymously: the timetable archive, the four real-time feeds and the sales site's fare search** |
| Base | `https://ssl.renfe.com` (timetable), `https://gtfsrt.renfe.com` (real time), `https://venta.renfe.com` (fares) |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `search_stations` | stations by name, ignoring case and accents: id and name | none |
| `search_trips` | the trains that run on a date from one station to another (ids or names; a city covers all its stations): train number, service, departure and arrival, duration | none |
| `search_fares` | one-way prices for one adult between two stations on a date (`Madrid` covers all its stations; any other city is one station): train, times, direct or connection, and every fare with its price and conditions | none |
| `train_status` | one running train: on time, late or early, delay in minutes, expected times at its next stops and, when published, its position | none |
| `service_alerts` | Renfe's current service alerts, newest first, optionally filtered by words | none |

No credential and no sign-in: the timetable is a published GTFS archive and the
status comes from Renfe's GTFS-RT JSON feeds. Those results carry "Data: Renfe
(CC BY 4.0)". Fares come from the public sales site, read as a visitor with no
account reads it, in one session per search with the cookies kept in memory; they
carry "Data: Renfe sales site". If Renfe puts that site behind a waiting queue the
tool says so and stops: it does not wait in the queue or get around it. Your own
trips and buying are not offered: they need the signed-in site, behind a login
and bot protection that Pontix does not defeat. The timetable covers long-distance, high-speed and medium-distance trains;
Cercanías is not in it. See [../adapters/renfe/README.md](../adapters/renfe/README.md).

### `lupa` — Club Lupa (supermarket loyalty app, read-only)

| | |
| --- | --- |
| Source | `private_api` — the API of Lupa's own loyalty app |
| Category | `supermarket` |
| Country | `ES` |
| **Field names confirmed** | **2026-12-10, anonymously: products, stores and fresh offers. Tickets and coupons: not run with a token yet** |
| Base | `https://digitalexposer.konvergence.it/egapi/api/Lupa/` |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `search_products` | products by name: id, name, image. No price | none |
| `get_product` | one product's label: nutrition lines, ingredients, storage, producer, alcohol, safety. No price | none |
| `find_stores` | stores by city, postal code and/or province: id, address, coordinates | none |
| `fresh_offers` | one store's fresh-food offers, repeats removed, with approximate prices (the API rounds to the euro) | none |
| `list_tickets` | your tickets newest first: id, date, amount, store, amount saved | your token |
| `get_ticket` | one of your tickets from its PDF: item lines with the exact price, total, VAT, club points, date and till | your token |
| `list_coupons` | your current and upcoming coupons | your token |

The product, store and offer tools are anonymous. The three about your own
account need a token: `pontix login lupa` (or Connect in the panel) signs in with
your Club Lupa user and password the way the app does, sending the password as
an MD5 hash because the app does, and stores only the token, never the password.
Pasting the `token` header your own app sends, captured with an HTTPS proxy on
your own device, as `PONTIX_LUPA_TOKEN` still works as a fallback. The card code is read from the token. It is the app and
not the online shop on purpose: the shop is behind an F5 bot filter, and the
app's API needs no browser. Activating a coupon is a write and is not offered.
The ticket PDF is read by a small in-adapter reader that refuses encrypted files
and Type0 fonts. See [../adapters/lupa/README.md](../adapters/lupa/README.md).

### `fuel` — Fuel prices in Spain (Ministry open data)

| | |
| --- | --- |
| Source | `official_api` — the open data the Spanish Ministry for the Ecological Transition publishes (also on datos.gob.es) |
| Category | `transport` |
| Country | `ES` |
| **Field names confirmed** | **2026-12-10, anonymously: the product and province lists, the per-product station list and the full station list** |
| Base | `https://energia.serviciosmin.gob.es/ServiciosRestCarburantes/PreciosCarburantes` |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `list_products` | the fuels: id, name and short code (`GOA` diesel, `G95E5` 95 petrol) | none |
| `search_stations` | the cheapest stations for one fuel around a point (radius default 10 km, at most 50) or in a municipality and/or province, sorted by price then distance: id, brand, address, hours, price, straight-line distance, and when the prices were taken | none |
| `get_station` | every current price of one station, by id | none |

No credential and no sign-in. The product may be given as an id, a code or a plain
name such as "diesel" or "gasolina 95". Only public-sale stations are listed unless
`includeRestricted` is set, and a search returns at most 50 stations. Prices are
reported by the stations and refreshed about every 30 minutes; the connector keeps
the national list for each fuel (4 MB) and the full list (12 MB) in memory for 30
minutes. Every result carries the source credit. Not offered: price history,
maritime stations, routes. See [../adapters/fuel/README.md](../adapters/fuel/README.md).

### `alsa` — ALSA coach journeys and fares (public site, in a real browser)

| | |
| --- | --- |
| Source | `private_api` — the portal calls of alsa.es, run as same-origin fetches inside a page of a real browser (`browserOrigins`); behind Imperva bot protection that a plain request never passes |
| Category | `transport` |
| Country | `ES` |
| **Field names confirmed** | **2026-12-11, from a real browser: the origin and destination lists, the journey list with fares, and the fare packages** |
| Base | `https://www.alsa.es` (`/home` station resources, `/checkout` search, journey list and package resources) |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `search_stations` | stations and cities by name, with their stops; with an origin id, only its destinations | none |
| `search_journeys` | the one-way journeys between two stations on a date: times, line, transfers, duration, night bus, wifi, bookable, every fare and the cheapest price | none |
| `get_fare_packages` | the fare packages of one journey (extras and conditions) | none |

No credential and no sign-in, but it needs a configured browser (`PONTIX_LOGIN_CDP_URL`
or a local Chrome); without one the tools answer `not_supported`. Personal, low-volume
use: see [legal.md](legal.md). Not offered: sign-in, your tickets, return journeys and
buying. See [../adapters/alsa/README.md](../adapters/alsa/README.md).

### `iryo` — iryo trains and fares (public site, in a real browser)

| | |
| --- | --- |
| Source | `private_api` — the calls iryo.eu's own pages make to `api.iryo.eu`, run as fetches inside a page of a real browser (`browserOrigins`); the site shows that browser a Cloudflare "Verify you are human" check |
| Category | `transport` |
| Country | `ES` |
| **Field names confirmed** | **2026-12-11, from a real browser after the owner passed the check: the station list, and a journey search with its fares** |
| Base | `https://iryo.eu/es/home` (page and its public config), `https://api.iryo.eu/b2c` (`support/stations`, `config/sales-channel`, `availability/search`) |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `search_stations` | stations by name or city, with the stations an "all stations" group (Madrid) covers | none |
| `search_journeys` | the one-way journeys between two stations on a date: times, trains, transfers, duration, every fare with its price, the cheapest price and what each fare includes | none |

No credential and no sign-in, but it needs the compose `browser` service
(`PONTIX_LOGIN_CDP_URL`), because the check is passed in the browser's default window;
without it the tools answer `not_supported`. The first call (and any later one, when the
check comes back) fails with `human_check_required`, and the panel asks you to tick the
box yourself: see [Sites that show a human check](#sites-that-show-a-human-check). The
site's terms may forbid automated access; read them, and keep it personal and low-volume
([legal.md](legal.md)). Not offered: sign-in, your trips, return journeys, other
passenger types and buying (refs #36). See [../adapters/iryo/README.md](../adapters/iryo/README.md).

### `trainline` — Trainline trains and fares (public site, in a real browser)

| | |
| --- | --- |
| Source | `private_api` — the calls thetrainline.com's own pages make to its own `/api/` paths, run as fetches inside a page of a real browser (`browserOrigins`); the site is protected by DataDome, which may show that browser an interstitial or a human check |
| Category | `transport` |
| Country | `ES` |
| **Field names confirmed** | **2026-12-12, from a real browser: a journey search (Renfe, iryo and Ouigo, with fares). The station search's `connections` list mirrors the site's request and is still to be checked live** |
| Base | `https://www.thetrainline.com/es` (page), `/api/locations-search/v2/search` and `/api/journey-search/` |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `search_stations` | places (a city standing for all its stations, or one station) by name, with Trainline's location id | none |
| `search_journeys` | the one-way journeys between two places on a date, from a time: times, carriers (Renfe, iryo, Ouigo and others), train numbers, changes, duration, every fare with its price, the cheapest price and what each fare includes | none |

No credential and no sign-in, but it needs the compose `browser` service
(`PONTIX_LOGIN_CDP_URL`), because the check is passed in the browser's default window;
without it the tools answer `not_supported`. A call that meets the check fails with
`human_check_required` and the panel asks you to pass it yourself: see
[Sites that show a human check](#sites-that-show-a-human-check). A search never sends more
than two POSTs: if DataDome answers the first with its interstitial, the connector opens the
site's own results page and posts once more from there, and a second interstitial is the check.
Prices are Trainline's and can differ from the carrier's own site; Trainline may add a booking
fee at checkout. The site's terms may forbid automated access; read them, and keep it personal
and low-volume ([legal.md](legal.md)). Not offered: sign-in, your trips, railcards, return
journeys, other passenger types and buying. See [../adapters/trainline/README.md](../adapters/trainline/README.md).

### `idealista` — idealista homes for rent and sale (public site, in a real browser)

| | |
| --- | --- |
| Source | `private_api` — idealista.com's own server-rendered pages, fetched from inside a page of a real browser (`browserOrigins`) and read from their HTML; the site is protected by DataDome, which may show that browser an interstitial or a human check |
| Category | `marketplace` |
| Country | `ES` |
| **Field names confirmed** | **2026-12-12, from a real browser: a rental search (Madrid), a sale search (Valencia) and one listing, all without an account** |
| Base | `https://www.idealista.com` (page), `/alquiler-viviendas/<place>/`, `/venta-viviendas/<place>/` and `/inmueble/<id>/` |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `search_listings` | one page of 30 homes for rent or sale in a place, with the match total, price, size, rooms, floor, card features, short description, publication time and the agency when a business advertises; filters: min and max price, min size, bedrooms | `ad text written by advertisers` |
| `get_listing` | one listing: type, approximate zone, price and price per m², sizes, rooms, bathrooms, floor, the site's feature lists, the whole description and the agency when a business advertises | `ad text written by advertisers` |

No credential and no sign-in, but it needs the compose `browser` service
(`PONTIX_LOGIN_CDP_URL`), because the check is passed in the browser's default window;
without it the tools answer `not_supported`. A call that meets the check fails with
`human_check_required` and the panel asks you to pass it yourself: see
[Sites that show a human check](#sites-that-show-a-human-check). The place is idealista's URL
slug (`madrid-madrid`, `valencia/benimaclet`), copied from the path of a search on the site: its
place autocomplete is under `/ajax/`, which its `robots.txt` disallows, so there is none. Phone
numbers and emails in descriptions are replaced by `[redacted]`, and a private advertiser's name
is never returned. One page is read per call. The site's terms may forbid automated access; read
them, and keep it personal and low-volume ([legal.md](legal.md)). Not offered: sign-in,
favourites, contacting an advertiser, photos and place search. See
[../adapters/idealista/README.md](../adapters/idealista/README.md).

### `fotocasa` — Fotocasa homes for rent and sale (public site, plain HTTP)

| | |
| --- | --- |
| Source | `private_api` — fotocasa.es's own pages, fetched over plain HTTP; each page embeds the JSON it renders from (`__initial_props__`), and that JSON is what is read. No browser, no challenge page |
| Category | `marketplace` |
| Country | `ES` |
| **Field names confirmed** | **2026-12-13, from live pages: a rental search (Madrid, with filters, a district and page 2), a sale search (Valencia) and two listings, all without an account** |
| Base | `https://www.fotocasa.es`, `/es/alquiler/viviendas/<place>/<zone>/l[/<page>]`, `/es/comprar/viviendas/<place>/<zone>/l` and `/es/<alquiler\|comprar>/vivienda/<place>/<slug>/<id>/d` |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `search_listings` | one page of 30 homes for rent or sale in a place, with the match total, price, size, rooms, bathrooms, zone, approximate coordinates, card amenities, short description, publication date and the agency when a business advertises; filters: min and max price, min size, minimum rooms | `ad text written by advertisers` |
| `get_listing` | one listing: type, approximate place, price, size, rooms, bathrooms, floor, age, conservation, orientation, lift, furnished, amenities, the whole description, publication date and the agency when a business advertises | `ad text written by advertisers` |

No credential, no sign-in and no browser. The place and zone are the slugs of the site's search
URLs (`madrid-capital` and `chamberi`, or `todas-las-zonas` for the whole place), copied from the
path of a search on the site: its place autocomplete is an internal gateway, outside the `/es/`
pages `robots.txt` allows, so there is none. `get_listing` takes the operation (`rent` or `sale`)
because the site sends an id under the wrong one to a search page; left out, the connector tries
rent and then sale. Phone numbers and emails in descriptions are replaced by `[redacted]`, and a
private advertiser's name is never returned. One page is read per call. The site's terms may
forbid automated access; read them, and keep it personal and low-volume ([legal.md](legal.md)).
Not offered: sign-in, favourites, contacting an advertiser, photos and place search. See
[../adapters/fotocasa/README.md](../adapters/fotocasa/README.md).

### `tecnoempleo` — Tecnoempleo IT job offers in Spain (public site, plain HTTP)

| | |
| --- | --- |
| Source | `private_api` — tecnoempleo.com's own pages, fetched over plain HTTP. A results page is read from its offer cards and an offer from the schema.org `JobPosting` data the page embeds. No browser |
| Category | `jobs` |
| Country | `ES` |
| **Field names confirmed** | **2026-12-21, from live pages: a keyword search with province, remote and experience filters, and an offer, all without an account** |
| Base | `https://www.tecnoempleo.com`, `/ofertas-trabajo/?te=<keyword>&pr=,<province>,&en_remoto=,<mode>,&ex=,<level>,&pagina=<n>` and `/<title>/<skills>/rf-<id>` |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `search_offers` | one page of 30 offers: id, url, title, company, workplace and remote mode when the card says it plainly, publication date, skills, role and a short snippet; filters: keyword, province, remote mode, minimum experience | `ad text written by advertisers` |
| `get_offer` | one offer: title, company, dates, employment type, remote, location, the whole description, salary when published, experience, contract, workday, role and skills | `ad text written by advertisers` |

No credential, no sign-in and no browser. The province is validated against the site's own list
before any request. `get_offer` takes the offer's full URL from a search result (only `https://www.tecnoempleo.com` is
followed); the site has no page for a bare id, so one is refused. Phone numbers and emails in descriptions are replaced by `[redacted]`. If
the site answers a bot check instead of a page, the tool reports an error and does not try to get
past it. One page is read per call. The site's terms may forbid automated access; read them, and
keep it personal and low-volume ([legal.md](legal.md)). Not offered: sign-in, applying to an offer,
saved offers and company pages. See [../adapters/tecnoempleo/README.md](../adapters/tecnoempleo/README.md).

### `eures` — EURES job vacancies across the EU/EEA (public JSON API, plain HTTP)

| | |
| --- | --- |
| Source | `private_api` — the EURES portal's own JSON API, the one its web app calls, over plain HTTP. No browser |
| Category | `jobs` |
| Country | none: every EU/EEA country |
| **Field names confirmed** | **2026-12-22, from live answers: a search with country, region, schedule, experience and recency filters, and one vacancy, all without an account** |
| Base | `https://europa.eu/eures/api/jv-searchengine/public`, `POST /jv-search/search` (JSON body) and `GET /jv/id/<id>?lang=<lang>` |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `search_offers` | one page of 25 vacancies, newest first: id, title, employer, locations, publication and last update dates, schedule, offering, a short snippet, languages and the portal page; filters: keyword, country, NUTS region, schedule, experience, how recently posted or updated | `vacancy text written by employers` |
| `get_offer` | one vacancy by id, in the language asked for: title, reference, employer, locations, schedule, positions, employment period, experience, languages, the whole description and the application instructions | `vacancy text written by employers` |

No credential, no sign-in and no browser. Recruiter contact details (the answer's `personContacts`) are never
read, and emails and phone numbers in the vacancy text are replaced by `[redacted]`. The id is validated before any request. If the portal
answers a web page instead of data, or refuses, the tool reports an error and does not try to get past
it. One page is read per call. The portal's terms may restrict automated access; read them, and keep it
personal and low-volume ([legal.md](legal.md)). Not offered: sign-in, applying to a vacancy, CVs and
alerts. See [../adapters/eures/README.md](../adapters/eures/README.md).

### `indeed` — Indeed Spain job offers (public site, in a real browser)

| | |
| --- | --- |
| Source | `private_api` — es.indeed.com's own pages, fetched from inside a page of a real browser (`browserOrigins`); each page embeds the JSON it renders from (`window.mosaic.providerData` and `window._initialData`), and that JSON is what is read. The site is behind Cloudflare, which may show that browser a human check |
| Category | `jobs` |
| Country | `ES` |
| **Page shapes confirmed** | **2026-12-22, from a real browser: a search with keyword, place and recency filters, and one offer opened through its job key, all without an account** |
| Base | `https://es.indeed.com` (page), `/jobs?q=<keyword>&l=<place>&fromage=<days>` and `/jobs?l=España&vjk=<jobkey>` |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `search_offers` | the first page of a search (15 offers) and the total the site reports: id, title, company, place, remote, publication date, job types, salary when stated, a short snippet, sponsored and the Indeed page; filters: keyword, place, how recently posted (a keyword or a place is required) | `job text written by advertisers` |
| `get_offer` | one offer by job key or by an Indeed link holding `jk=` or `vjk=`: title, company, place, job type, salary when stated, benefits and the whole description | `job text written by advertisers` |

No credential and no sign-in, but it needs the compose `browser` service
(`PONTIX_LOGIN_CDP_URL`), because the check is passed in the browser's default window;
without it the tools answer `not_supported`. A call that meets Cloudflare's check fails with
`human_check_required` and the panel asks you to pass it yourself (the check is recognised by the
`cf_clearance` cookie): see [Sites that show a human check](#sites-that-show-a-human-check).
Only the first page of results exists for a visitor: the next ones redirect to a sign-in, so a
search is refined with other words, another place or `postedWithin` instead. When Indeed asks to
sign in (its bot detection, the wall after the first page, a refusal) the tool says so as
`upstream_unavailable`: the connector is anonymous only and never signs in. Phone numbers and
emails in the text are replaced by `[redacted]`. One page is read per call. **Risk, accepted by the
owner:** Indeed's `robots.txt` and terms of service do not welcome automated reading. It is kept to
personal, low-volume, read-only use, challenges are handed to the human and never solved, and
nothing is forged, copied or hidden ([legal.md](legal.md)). Not offered: sign-in, the pages after
the first, applying to an offer and company pages. See
[../adapters/indeed/README.md](../adapters/indeed/README.md).

### `glassdoor` — Glassdoor Spain job offers (public site, in a real browser)

| | |
| --- | --- |
| Source | `private_api` — www.glassdoor.es's own pages, fetched from inside a page of a real browser (`browserOrigins`); each page is a Next.js app whose data travels as `self.__next_f.push` strings, and that data is what is read. The site is behind Cloudflare, which may show that browser a human check |
| Category | `jobs` |
| Country | `ES` |
| **Page shapes confirmed** | **2026-12-22, from a real browser: the city autocomplete, a search with keyword, city and recency filters, and one offer opened through its listing id, all without an account** |
| Base | `https://www.glassdoor.es` (page), `/autocomplete/location?locationTypeFilters=CITY&caller=jobs&term=<city>` and `/Empleo/<city>-<keyword>-empleos-SRCH_IL…_IC<cityId>_KO….htm?fromAge=<days>&jl=<listingId>` |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `search_offers` | the first page of a search (up to 30 offers) and the total the site reports, with the city the name was resolved to: id, title, company, place, days since posted, easy-apply, sponsored, salary when stated, a short snippet and the Glassdoor page; filters: keyword, city, how recently posted (a keyword or a city is required) | `job text written by advertisers` |
| `get_offer` | one offer by listing id or by a Glassdoor link holding `jl=` or `jobListingId=`: title, company, place, salary when stated, skills, the employer's rating and the whole description | `job text written by advertisers` |

No credential and no sign-in, but it needs the compose `browser` service
(`PONTIX_LOGIN_CDP_URL`), because the check is passed in the browser's default window;
without it the tools answer `not_supported`. A call that meets Cloudflare's check fails with
`human_check_required` and the panel asks you to pass it yourself (the check is recognised by the
`cf_clearance` cookie): see [Sites that show a human check](#sites-that-show-a-human-check).
Only the first page of results exists for a visitor (the next one repeats it), so a search is
refined with other words, another city or `postedWithin`. The place is the name of a Spanish
city, looked up in Glassdoor's own city list (the first Spanish match is used and the answer says
which); regions and countries are not supported. The site's own listing page refuses a visitor
with a security check, so an offer is read from the search page that carries it. Phone numbers and
emails in the text are replaced by `[redacted]`. One browser page is used per call. **Risk,
accepted by the owner:** Glassdoor's `robots.txt` and terms of service do not welcome automated
reading. It is kept to personal, low-volume, read-only use, challenges are handed to the human and
never solved, and nothing is forged, copied or hidden ([legal.md](legal.md)). Not offered:
sign-in, the pages after the first, regions, reviews and applying to an offer. See
[../adapters/glassdoor/README.md](../adapters/glassdoor/README.md).

### `masmovil` — MásMóvil account (your own, read-only)

| | |
| --- | --- |
| Source | `private_api` — the API of MásMóvil's own customer web app, called from a page of the Pontix browser where you are signed in |
| Category | `telco` |
| Country | `ES` |
| **Field names confirmed** | **2026-12-14, live, for the endpoints and fields named in the README; the amounts of SMS and unlimited allowances are read defensively and not yet seen** |
| Base | `https://api-masmovil.masmovil.es` (web app: `https://yosoymas.masmovil.es`) |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `list_lines` | your accounts (id, contract type, billing period, next billing date) with their lines (subscription id, phone number, type, status) | none |
| `get_usage` | data (MB), calls (seconds) and SMS consumed, remaining and included this period, by allowance, with expiry; one line, or every mobile and landline line (the only types MásMóvil reports usage for) | none |
| `get_plan` | plan products (data and voice included) and add-ons with their allowance and price (amount before tax, tax, total) of one line, or every mobile and landline line | none |
| `list_invoices` | invoices with date, period, number, status and amounts (before tax, tax, total; MásMóvil's own names for these are swapped, so they are renamed), for one account or every account | none |
| `get_invoice_pdf` | saves one invoice's PDF in the file store and returns a link the owner opens in the panel | none |

No credential is stored. You sign in once, by hand, at `https://yosoymas.masmovil.es` in the Pontix
browser (the sign-in has a reCAPTCHA, which nothing automates); the web app keeps its short-lived token
in `localStorage` and the runtime signs the connector's calls with it (see
[Signing requests with the site's own token](#signing-requests-with-the-sites-own-token)). The
connector never sees the token. Signed out, a call fails with `auth_required`, and the panel's
**Test the connection** then opens the site in the Pontix browser and the viewer for you, and tests again
until you have signed in. It needs the compose
`browser` service (`PONTIX_LOGIN_CDP_URL`); without it the tools answer `not_supported`. The customer
record (name, address, email, ID number) is never requested. Not offered: any change to the account,
and MásMóvil Energía. See [../adapters/masmovil/README.md](../adapters/masmovil/README.md).

### `woodpecker` — Woodpecker CI (your own server; one write tool)

| | |
| --- | --- |
| Source | `official_api` — Woodpecker's REST API, the one its own web UI uses, on the server you host |
| Category | `developer` |
| Country | none |
| **Field names confirmed** | **2026-12-19, one live Woodpecker 3.16.0 server: the sign-in and the four read tools; the restart tool not run live** |
| Base | the address you give, plus `/api` (a sub-path such as `https://example.com/ci` is kept) |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `list_repos` | your active repositories with the status of each one's latest pipeline | none |
| `list_pipelines` | one repository's pipelines, newest first, filtered by branch, event and status; paged | third-party data |
| `get_pipeline` | one pipeline with its configuration errors, its workflows and every step's state, exit code and error; no logs | third-party data |
| `why_failed` | the latest failed pipeline (or the one you name): each failing step with its exit code, error and the last log lines, in one call; also says when it did not fail, is still running, or failed before any step ran | third-party data |
| `restart_pipeline` | **writes**: runs a pipeline again as a plain restart (no event, deploy target or variables) and returns the new pipeline, so you can follow it with `why_failed`; needs push permission on the repository | `--allow-writes` and third-party data |

Credentials: the server address (`PONTIX_WOODPECKER_SERVER_URL`, https only) and a token that
`pontix login woodpecker` takes from the server's own "CLI and API" page after you sign in to it in the
Pontix browser. **A Woodpecker token has no scopes**: it can do everything your account can, so
what this connector can do is a property of its code (`GET` requests, plus the one `POST` of `restart_pipeline`, which stays off until you allow writes), not of the token. Core sends
the token to the saved address and nowhere else, and drops it when the address changes. Commit subjects,
authors and build logs are text other people and builds wrote, so those tools wait for your opt-in and
tell the model not to follow them. Not offered: starting a pipeline from nothing, cancelling, approving or deleting anything,
secrets, registries and agents. See [../adapters/woodpecker/README.md](../adapters/woodpecker/README.md).

### `datadis` — Datadis electricity data (your own account, read-only)

| | |
| --- | --- |
| Source | `official_api` — Datadis, the platform the Spanish electricity distributors publish meter readings on |
| Category | `utility` |
| Country | `ES` |
| **Field names confirmed** | **2026-12-11, against one live account (distributor Viesgo), all four tools** |
| Base | `https://datadis.es` (`/nikola-auth/tokens/login`, `/api-private/api/*-v2`) |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `list_supplies` | the supply points: cups, address, distributor, point type, validity | none |
| `get_contract` | contracts newest first, the current one marked: contracted power per period, marketer, tariff, dates | none |
| `get_consumption` | kWh over a range of months summed by month, day (default) or hour, real versus estimated readings, an average per hour of the day, and a `coverage` block with the missing and incomplete days | none |
| `get_max_power` | maximum power readings, the highest, and the comparison with the contracted power | none |

Credentials: `nif` and `password` of your own Datadis account, both secret. `cups` may be
left out when the account has one supply. A range is at most 24 months and no older than
about two years; hour granularity covers one month. Datadis limits each identical query to
about once a day, so every answer is kept in memory for 24 hours, empty ones included.
Not offered: invoices and prices, quarter-hourly data, supplies you only have authorised
access to. See [../adapters/datadis/README.md](../adapters/datadis/README.md).

### `telegram` — Telegram (your own account, read-only)

| | |
| --- | --- |
| Source | `official_api` (MTProto user API, as you, not a bot) |
| Category | `messaging` |
| Country | none |
| **Field names confirmed** | **not run against a live account yet; tested against a fake connection only** |
| Base | MTProto through `@mtcute/core` (pinned `0.32.8`, no native dependency), no HTTP endpoint |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `get_me` | your id, name and username | — |
| `list_chats` | your chats: id, title, type, unread count, pinned, preview of the last message | third-party data |
| `read_messages` | one chat's messages, newest first, paged; long text cut and marked | third-party data |
| `search_messages` | messages matching a text, in one chat or all | third-party data |
| `download_media` | one message's attachment, stored on the server for a few days; returns a panel link, not the file | third-party data |

Credentials: `PONTIX_TELEGRAM_API_ID`, `PONTIX_TELEGRAM_API_HASH` (your own, from
my.telegram.org) and `PONTIX_TELEGRAM_SESSION`, obtained with `pontix login telegram` (a QR
sign-in in the terminal). **Personal use only, at your own risk:** Telegram's API terms restrict
how platform data may be used, including with AI services, and the login makes you accept that
before it contacts Telegram. The connector declares an exclusive session (one live connection per
account), so run one shared `pontix serve --http`. See
[../adapters/telegram/README.md](../adapters/telegram/README.md).

### `duin` — DUIN gym (eGym / NetPulse)

| | |
| --- | --- |
| Source | `private_api` — undocumented, expect breakage |
| Category | `sport` |
| Country | `ES` |
| **Field names confirmed** | **2026-11-17, against one live account at one gym: the plans, activities and workouts responses and the opt-ins healthcheck. The two sign-in responses come from earlier capture notes.** |
| Base | sign-in on `https://duetsport.netpulse.com`, data on `https://mwa-api.int.api.egym.com` with a bearer token |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `duin_list_workouts` | your workouts in a date range, most recent first: local completion time and timezone, plan name and kind, exercise count | — |
| `duin_list_plans` | the plans you can start (your own, a trainer's, the gym's), with kind, exercise count and whether you may edit or delete each | — |
| `duin_get_plan` | one plan with its exercises (name, activity id, category, main muscles) and sets (type, reps or duration, weight) | — |
| `duin_search_activities` | a page of eGym's exercise catalogue: id, name, category, difficulty, met | — |
| `duin_add_plan_exercise` | **writes**: appends a catalogue exercise with sets to one of your own plans (rewrites the whole plan) and returns the plan | `--allow-writes` |
| `duin_remove_plan_exercise` | **writes**: removes one exercise from one of your own plans (rewrites the whole plan) and returns the plan | `--allow-writes` |
| `duin_set_plan_exercise_sets` | **writes**: replaces all the sets of one exercise in one of your own plans (rewrites the whole plan) and returns the plan | `--allow-writes` |

Credentials: `PONTIX_DUIN_EMAIL` and `PONTIX_DUIN_PASSWORD`, plus two optional
test-only host overrides (`PONTIX_DUIN_BASE_URL`, `PONTIX_DUIN_EGYM_BASE_URL`).
The package is `private: true` and is discovered from a checkout of this
repository, not installed from npm. The catalogue is eGym's whole exercise line,
not the gym's inventory. It is one account at one gym; `search_activities` filter
values beyond the four the tool accepts have not been exercised. See
[../adapters/duin/README.md](../adapters/duin/README.md).

## Sites that show a human check

Some sites show the Pontix browser a CAPTCHA-style check (Cloudflare's "Verify you
are human"). A connector that works behind one declares it as data (`humanCheck`).
Pontix never solves it: **you** pass it yourself, once, in the Pontix browser, like
a sign-in. When a call finds the check, the connector stops with
`human_check_required`, the panel shows a notice on its card, and **Confirm you're
human** opens the check page in the browser you can watch. You tick the box, the
page closes by itself, and the notice goes away. Pontix never clicks, solves, hides
the automation, spoofs a fingerprint or replays a token. The connector's data calls
run in that same browser, so they carry the cookie you earned.

This needs the compose `browser` service (`PONTIX_LOGIN_CDP_URL`) and is offered only
to connectors without credentials, because the browser's default window is shared.
Known limit: the browser profile lives in memory, so restarting the browser
container asks you again. See [legal.md](legal.md) and
[adapter-guide.md](adapter-guide.md#when-the-site-shows-a-human-check).

## Signing requests with the site's own token

Some sites keep the access token their own web app uses in the page's storage
(`localStorage` or `sessionStorage`) and send it to their API as
`Authorization`. A connector that runs its data calls in the Pontix browser
(`browserOrigins`) can declare where that token is, and the runtime signs the
connector's `page.fetch` calls with it. Use it when the API answers 401 without
the header and the owner can already sign in to the site in the browser; do not
use it for a site that needs no token, or to carry one you got elsewhere.

Such a connector opens its pages in the browser's default context, the window
the owner sees in the viewer and signs in to, not in a context of its own,
which would hold no storage. So it needs the compose `browser` service
(`PONTIX_LOGIN_CDP_URL`); with a locally started Chrome it answers
`not_supported`.

When the owner presses **Test the connection** and there is no session
(`auth_required`), the panel opens the `browserAuth` origin in that browser,
shows the viewer, and runs the test again every few seconds, for up to 5 minutes,
until it passes. It only navigates: the sign-in, CAPTCHA included, is the
owner's. This applies only to connectors that declare `browserAuth`; for any
other, `auth_required` keeps its meaning.

```ts
browserOrigins: ["https://app.example.test", "https://api.example.test"],
browserAuth: {
  origin: "https://app.example.test", // the page that keeps the token
  storage: "localStorage",            // or "sessionStorage"
  key: "session-store",
  jsonPath: "auth.accessToken",       // omit when the value itself is the token
  expiresPath: "auth.expiresAt",      // optional, same path syntax
  scheme: "Bearer",                   // omit to send the raw token
  hosts: ["https://api.example.test"],
},
```

- **The runtime reads it, the adapter never sees it.** The runtime reads exactly
  that storage key inside the page and adds the `authorization` header to the
  fetch. The adapter only calls `page.fetch("https://api.example.test/v1/x")`;
  it is never handed the value, and an `authorization` header it passes is
  replaced. This is what keeps the connector's code outside the trust boundary
  for the token.
- **Only declared hosts.** The header goes only to a fetch to one of `hosts` from
  a page of `origin`. `origin` and every host must be in `browserOrigins`; hosts
  are 1 to 4 https origins on a real domain name (no IP address, no
  `localhost`). The header can only be `authorization`.
- **Expiry.** `expiresPath` is read as unix seconds or milliseconds (a number
  below 1e11 is seconds) or an ISO 8601 date. When it has passed, or the API
  answers 401, the runtime reloads the page once so the site renews its own token,
  then retries once. A new token is used at once; a still-valid one that did not
  change gets 2 s for the site to replace it, then is used as it is; only a
  missing or expired one is waited for (up to 15 s). The storage is read only
  while the page is exactly on `origin`; a renewal that passes through another
  page and comes back is waited for. Fetches that need a renewal at the same time
  share one reload, and all of them get the same error if it fails. Nothing is
  renewed by Pontix itself.
- **No token, no call.** With nothing usable in storage (the owner is signed out,
  or the site never renewed it), the call fails with `auth_required`: the owner
  signs in to the site in the Pontix browser. It is not `human_check_required`,
  which is for a CAPTCHA the panel can walk the owner through. That outcome is
  remembered for 60 s per opened page, so calls right after it fail at once
  instead of reloading and waiting again; a token that shows up in storage, or a
  newly opened page, ends it.
- **Never logged.** The token is not in results, errors or logs.

For a binary answer (a PDF), pass `responseType: "base64"` to `page.fetch`: the
body comes back in `base64` (and `text` is empty). Any body, text or base64, is
capped at 20 MiB inside the page (by `content-length`, and by counting bytes as it
streams) and checked again by the host; a bigger one fails with `upstream_changed`.

A second connector uses it the same way: copy the block, change the origins, the
key and the path to where that site keeps its token, and keep calling
`page.fetch` as before. (MásMóvil's web app, for example, keeps a JSON value
under one `localStorage` key and calls a separate API host.) See
[adapter-guide.md](adapter-guide.md#when-the-api-wants-the-token-the-sites-own-page-holds).

## Known, not installed

Playtomic is parked under `adapters/_parked`: its API now requires device
attestation (Firebase App Check), so Pontix cannot authenticate against it. No
other connector is known and uninstalled: `lupa` and `masmovil` are built (above).

A connector is published when somebody can maintain it. Ten broken connectors
are worse for everyone than two that work — see
[../packages/panel/catalog.json](../packages/panel/catalog.json), which is the
registry the panel reads.

## Keeping this page honest

Every row above comes from something the code declares: `sourceKind`,
`category`, `country`, `verifiedAt`, `readOnly` and `thirdPartyData` are all
fields on the adapter or its tools, and `pontix inspect` prints them. If this
page and `pontix inspect` disagree, **inspect is right** — regenerate from it
rather than editing prose.

```bash
pontix inspect | jq '.modules[] | {id, category, country, verifiedAt, tools: [.tools[].name]}'
```
