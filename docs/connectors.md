# Connectors

What exists, what is proven, and what is still a guess. Generated from
`conduit inspect` and the panel's registry, and true as of **2026-09-08**.

## The one column that matters

**Field names confirmed** is not a formality. These services publish no schema,
and a captured request says nothing about the shape of the response — so an
unconfirmed connector has plausible field names and no evidence, and answers a
first call with `upstream_changed` about as often as not.

One `conduit capture <module>` run against a real account settles it, and the
connector declares the date. Absent means nobody has run it.

## Installed

Confirmed connectors come first, then the ones nobody has run, so a reader meets
the evidence before the guesses.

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
| `get_player` | your name, email, gender | — |
| `list_upcoming_matches` | when, where, court, how many players | — |
| `search_open_matches` | the same, for a club you name | — |
| `list_match_players` | **other players' names and levels** — yours, or a club's | `--allow-third-party-data` |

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
a phone number, a DUPR id and photographs. `list_match_players` reads a name and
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
| `get_customer` | your name, email, postal code | — |
| `list_orders` | order id, date, status, total, item count | — |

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

Credentials: `CONDUIT_GCAL_CLIENT_ID`, `CONDUIT_GCAL_CLIENT_SECRET` and
`CONDUIT_GCAL_REFRESH_TOKEN`. conduit cannot ship an OAuth client: the
repository is public, so a committed secret would not be one. You create your own
Google Cloud project. A project left in "Testing" issues refresh tokens that
expire after 7 days, which is the failure you will actually hit.

Google publishes a schema, so this is not a guess in the way Mercadona's names
are, and a live run now backs it: `conduit capture gcal` ran on 2026-11-11, and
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

## Known, not installed

| Connector | Category | State |
| --- | --- | --- |
| `wallapop` | `marketplace` | Built, and discovered from a checkout of this repository. It is `private: true` and cannot be installed from npm at all, which is deliberate: no request was ever captured, so its tool surface and shapes are defined with nothing implemented behind them. |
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

```bash
conduit inspect | jq '.modules[] | {id, category, country, verifiedAt, tools: [.tools[].name]}'
```
