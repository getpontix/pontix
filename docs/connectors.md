# Connectors

What exists, what is proven, and what is still a guess. Generated from
`conduit inspect` and the panel's registry, and true as of **2026-11-05**.

## The one column that matters

**Field names confirmed** is not a formality. These services publish no schema,
and a captured request says nothing about the shape of the response — so an
unconfirmed connector has plausible field names and no evidence, and answers a
first call with `upstream_changed` about as often as not.

One `conduit capture <module>` run against a real account settles it, and the
connector declares the date. Absent means nobody has run it.

## Installed

### `playtomic` — padel courts and matches

| | |
| --- | --- |
| Source | `private_api` — undocumented, expect breakage |
| Category | `sport` |
| Country | none — one account and one API across a dozen of them |
| **Field names confirmed** | **2026-09-08, against a live account with a real booked match** |
| Base | `https://api.app.playtomic.io` |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `playtomic_get_player` | your name, email, gender | — |
| `playtomic_list_upcoming_matches` | when, where, court, how many players | — |
| `playtomic_search_open_matches` | the same, for a club you name | — |
| `playtomic_list_match_players` | **other players' names and levels** — yours, or a club's | `--allow-third-party-data` |

Credentials: `CONDUIT_PLAYTOMIC_EMAIL`, `CONDUIT_PLAYTOMIC_PASSWORD`, and
`CONDUIT_PLAYTOMIC_BASE_URL` (optional).

**What the live runs settled**, and none of it was guessable:

- **This API publishes a zone-less UTC wall clock.** A match booked for 18:30
  arrives as `16:30:00`. Asking "from now" with a local clock excluded a match
  ninety minutes away and made the account look empty; and the token expiry,
  read as local, landed an hour in the past, so the proactive renewal this
  connector exists to demonstrate silently never fired. `startsAt` is returned
  marked (`…Z`) for the same reason.
- `/v2/users/me` returns **33 keys and none is a level or rating**, so `level`
  was removed rather than left answering null forever. It lives on
  `/v1/social/users/me/stats`.
- The match route answers a **bare array**, no envelope, so `hasMore` is worked
  out from page fullness.
- `/v1/matches` answers **400 without a `user_id` or a `tenant_id`** — a scope
  is mandatory, which is why searching needs a club. The captured collection
  sends `visibility=PUBLIC`, which the service now **rejects outright**.
- `venue` comes from nested `tenant.tenant_name`; `court` from a flat
  `resource_name`, because this route has no `resource` object at all.
- `playerCount` is summed across `teams`, each with its own players.

**What it deliberately does not return.** Every player object carries an email,
a phone number, a DUPR id and photographs. `playtomic_list_match_players` reads a name and
a level, and never the account holder — see [legal.md](legal.md) for why those
are rules rather than choices.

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
| `mercadona_get_customer` | your name, email, postal code | — |
| `mercadona_list_orders` | order id, date, status, total, item count | — |

Credentials: `CONDUIT_MERCADONA_EMAIL`, `CONDUIT_MERCADONA_PASSWORD`, and
`CONDUIT_MERCADONA_BASE_URL` (optional).

The login flow works — it came from a captured request that ran. The **mappers
have never met a response**: both fixtures are `*.hypothesis.json`, and each
field still carries a list of candidate spellings because nobody knows which one
is real.

It also asks for `from_start_date` using a **local** clock. Playtomic turned out
to publish UTC and that cost two defects; this is a different service and may
well have a different convention, so it is left alone rather than changed on an
assumption. **One capture run answers it.**

```bash
conduit capture mercadona --env-file <path>
conduit capture mercadona --env-file <path> --write
```

### `duin` — gym workouts, plans and exercise catalogue

| | |
| --- | --- |
| Source | `private_api` — undocumented, expect breakage |
| Category | `sport` |
| Country | `ES` |
| **Field names confirmed** | **absent. Nobody has run `conduit capture duin` against a real account, so the connector declares no date.** |
| Base | `https://duetsport.netpulse.com` (login) and `https://mwa-api.int.api.egym.com` (reads) |

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `duin_list_workouts` | your workouts in a date range: id, when completed, name, duration, exercise count | — |
| `duin_list_plans` | the plans you can start, your own first: id, name, kind, exercise count, and whether you may edit or delete each | — |
| `duin_search_activities` | eGym's exercise catalogue, one page per call: id, name, category, difficulty, met | — |

Credentials: `CONDUIT_DUIN_EMAIL`, `CONDUIT_DUIN_PASSWORD`,
`CONDUIT_DUIN_BASE_URL` (optional) and `CONDUIT_DUIN_EGYM_BASE_URL` (optional).

**What is and is not confirmed.** The login and token responses, the plan
fields and the catalogue fields were read off a real capture. That capture was
not a `conduit capture` run, so none of it counts as confirmation, and the
connector claims no date. `duin_list_workouts` is weaker still: the capture
recorded that endpoint and its query parameters but no field name of a workout
entry, so **every name that tool reads is an unverified candidate**, as is the
unit of `duration`. Until that run happens, expect `upstream_changed` from it
about as often as not.

The service is two hosts, and each override decides where a different secret
goes. The member signs in on the gym chain's NetPulse host, which receives the
email and password. The reads go to eGym's `mwa-api`, which receives a
short-lived bearer token that NetPulse issued. **The NetPulse session cookie is
deliberately never sent to eGym**: it is a credential for a different party and
eGym has no business holding it.

**What the work settled**, from the code's own reasoning rather than a live run:

- **The plans response is about 1.2 MB, and almost all of it is dropped.** Each
  planned exercise carries a full activity object (names in every language,
  muscle mapping, images, videos). Only how many exercises a plan holds is
  read. The member's own plans sort first and `groups` counts each kind, so
  "you have 3 and the gym offers 180" can be said without 180 rows.
- **`editable: false` read as true.** The mapper's `present` coercion asks
  whether a key exists, so every plan the member could not edit would have said
  they could. Core gained a `boolean` coercion that keeps three answers apart:
  yes, no, and the service said nothing. `editable` and `deletable` are `null`
  for the last, which is not a no.
- **Two vocabularies are both called `category`.** The search filters by
  `STRENGTH`, `COORDINATION`, `MOBILITY` or `FITNESS_CLASS`; a returned row
  answers `FREE_WEIGHTS`, `EGYM_MACHINE`, `TREADMILL` and similar. A `STRENGTH`
  search returning `FREE_WEIGHTS` rows is the filter working, and the tool says
  so, or a model filters again and discards correct results.
- **The catalogue is not the gym's inventory.** It is eGym's whole exercise
  line, smart machines this gym does not own included, so a result is no
  evidence the gym has it. It is in the tool description for that reason.
- **`hasMore` is the service's own next-page token and nothing else.** This
  answers the question differently from `playtomic`'s `hasMore`, which is worked
  out from page fullness: that route sends a bare array with nothing to read,
  while this one publishes a `nextPageToken`. Arithmetic over `total` was tried
  and removed, because every version of it guesses what the earlier pages held.
  The cost is stated: if that key is renamed, paging stops after the first page.
  `conduit capture duin` reports which candidate key each field hit, which is
  where that would show.
- **The catalogue search is the only cached tool, for one hour.** It is eGym's
  static library, not the member's data. Workouts and plans are not cached,
  because a member who logs a session or makes a plan asks about it straight
  away.
- **One unreadable row fails the whole call, on purpose.** The rows come from one
  API down one code path, so every row being bad is far likelier than one, and
  that is drift, which should be loud. A capture showing genuinely mixed rows is
  the evidence that would change it.

```bash
conduit capture duin --env-file <path>
conduit capture duin --env-file <path> --write
```

## Known, not installed

| Connector | Category | State |
| --- | --- | --- |
| `wallapop` | `marketplace` | Built, and discovered from a checkout of this repository — outside one, `pnpm add @conduit/adapter-wallapop`. Tool surface and shapes defined; no request ever captured, so nothing is implemented behind them. |
| `lupa` | `supermarket` | Requests captured, no adapter written. |
| `masmovil` | `telco` | Requests captured, no adapter written. |

A connector is published when somebody can maintain it. Ten broken connectors
are worse for everyone than two that work — see
[../packages/panel/catalog.json](../packages/panel/catalog.json), which is the
registry the panel reads.

## Keeping this page honest

Every row above comes from something the code declares: `sourceKind`,
`category`, `country`, `verifiedAt`, `readOnly` and `thirdPartyData` are all
fields on the adapter or its tools, and `conduit inspect` prints them. If this
page and `conduit inspect` disagree, **inspect is right** — regenerate from it
rather than editing prose.

Tools are listed by the name a client calls, which the runtime prefixes with
the module: an adapter declares `list_orders` and a client sees
`mercadona_list_orders`. `conduit inspect` prints the prefixed name, so that is
what belongs here; the unprefixed one is what you write in `defineTool`, and
[adapter-guide.md](adapter-guide.md) uses it for that reason.

One thing this page states that `conduit inspect` does not print: whether a
tool caches, and for how long. `cacheTtlMs` is declared on the tool like the
rest, but inspect leaves it out, so that claim is read from the source.

```bash
conduit inspect | jq '.modules[] | {id, category, country, verifiedAt, tools: [.tools[].name]}'
```
