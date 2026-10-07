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

```bash
conduit inspect | jq '.modules[] | {id, category, country, verifiedAt, tools: [.tools[].name]}'
```
