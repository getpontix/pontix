# @conduit/adapter-playtomic

Status: **both tools verified against a live account with a real booked match**
(2026-09-08). Every candidate list is collapsed to the name the service actually
sends, and both fixtures carry real key names with invented values.

- Source kind: `private_api` — undocumented endpoints, expect breakage.
- Access: read-only, with your own account credentials, rate limited.
- Base URL: `https://api.app.playtomic.io`

## Credentials

| Variable | Required | Notes |
| --- | --- | --- |
| `CONDUIT_PLAYTOMIC_EMAIL` | yes | Your own account |
| `CONDUIT_PLAYTOMIC_PASSWORD` | yes | Stays in your environment, never in the repo |
| `CONDUIT_PLAYTOMIC_BASE_URL` | no | **Testing only.** Overrides the API host — which is the host your credentials are sent to. |

## Tools

| Tool | Read-only | Cache |
| --- | --- | --- |
| `playtomic_get_player` | yes | 5 min |
| `playtomic_list_upcoming_matches` | yes | 2 min |

## Authentication — the proactive lifecycle

This is the connector that exercises the half of `@conduit/core`'s
authentication lifecycle Mercadona cannot reach.

`POST /v3/auth/login` returns an access token, a refresh token, a published
expiry and the player's user id. Because the expiry is published, core renews
through `POST /v3/auth/token` **before** a request would fail, rather than
recovering after one is rejected.

Two details are load-bearing, and both are pinned by tests:

- **The refresh token is rotated only sometimes.** When the renewal response
  omits it, the previous one is kept; dropping it would make the next renewal
  impossible and force a pointless full login.
- **Only the login returns the user id**, and every match query filters by it,
  so it is carried across renewals as part of the session token.

If the expiry cannot be parsed — the wire format was never pinned down, so an
ISO timestamp and an epoch in either unit are all accepted — it is reported as
absent rather than guessed, and core falls back to reactive recovery. Worse,
but correct.

## Before you trust the output

The collection this adapter was built from recorded **requests but not
responses**, and its own notes say the matches route "needs validation against
a real account response". Every field name in `src/schema.ts` is therefore a
best guess, tolerant of several naming variants rather than pinned to one.

That state is deliberate and it fails honestly: a shape that does not match
raises `upstream_changed` listing the keys the upstream actually sent (keys
only — a match document carries player names and a venue address).

To finish the adapter:

```bash
conduit capture playtomic --env-file <path>          # what hit, what did not
conduit capture playtomic --env-file <path> --write  # collapse to the real names
```

Run it **while you have an upcoming match booked**, or the matches route has
nothing to learn from and its candidate lists stay as guesses. It reports key
names and never a value, so it is safe to point at your own account.

### What the live runs settled

- `/v2/users/me` returns **33 keys and none is a level or a rating**. Playtomic
  publishes that on `/v1/social/users/me/stats`, so `level` was removed from
  `get_player` rather than left in place always returning null. A field that
  can never be populated is worse than a missing one.
- The player's real names are `user_id`, `full_name`, `email`, `gender` — the
  candidate lists for those are collapsed and the tolerance is gone. If
  Playtomic renames one, the drift report names the new key and the fix is one
  line of `mappers.json`.
- `venue` answers from the **nested** `tenant.tenant_name`; `court` answers from
  a **flat `resource_name`**, because this route has no `resource` object at
  all. Both nested rules are kept for a route that does nest them.
- **This API publishes a zone-less UTC wall clock**, and that cost two defects:
  - `from_start_date` was asked with the machine's *local* clock, so a match
    booked for 18:30 — arriving as `16:30:00` — was excluded at 16:50 while
    still ninety minutes away. The account looked empty.
  - The access token expiry arrived as `15:55:03` while UTC read `14:55:03`.
    Read as local that is an hour in the *past*, `readExpiry` refuses a
    non-future value, and the proactive renewal this connector exists to
    demonstrate silently never happened. The key is `access_token_expiration`,
    not `access_expiration`; fixing the name alone would have changed nothing.
- `startsAt` is returned marked (`…16:30:00Z`) rather than raw. Handing a model
  an unmarked wall clock is two hours of error it cannot detect.
- The route answers with a **bare array**, no envelope, which is why `hasMore`
  is computed from page fullness and cannot be read from a cursor.
- `playerCount` is summed across `teams`, each with its own `players`. Only the
  number leaves this adapter: those player objects carry names, emails, phone
  numbers and levels belonging to other people.

## Tools, and which of them carry somebody else's data

| Tool | Returns | Opt-in |
| --- | --- | --- |
| `get_player` | your name, email, gender | no |
| `list_upcoming_matches` | when, where, how many are in | no |
| `search_open_matches` | the same, for a club you name | no |
| **`list_match_players`** | **the other players' names and levels — yours, or a club's** | **`--allow-third-party-data`** |

`list_match_players` answers two questions with one call, because the service
scopes `/v1/matches` by `user_id` or by `tenant_id` and the difference is which
one is sent:

```
list_match_players()                    who you are playing with
list_match_players({ venueId: "..." })  who is already in a club's matches
```

The second is what makes "find me a match" useful: a match with one player in it
has three places free, and now you can see who is in it before joining.

It is separate from `list_upcoming_matches` and `search_open_matches` on
purpose. "Do I play today" and "is there a court free" must not cost the same
decision as "who with", and folding them together would put the whole connector
behind an opt-in.

**The account holder is not in it.** Matched on the id the login returned — not
on a name, because two people can share one and nobody should be dropped from a
roster by coincidence. Everything behind the third-party gate should be somebody
else's data and nothing more: leaving the operator in would put their own name
behind an opt-in that exists to protect other people.

It reads a **name and a level**, and nothing more. The route also publishes each
player's email, phone number, DUPR id and photographs; none of that is needed to
answer the question, and every extra field is a third party's detail handed
somewhere it did not need to go.

`search_open_matches` requires a club id, and that is the service's rule rather
than ours: measured 2026-09-08, the route answers **400** without either a
`user_id` or a `tenant_id`. The captured collection also sends
`visibility=PUBLIC`, which the service now **rejects outright** — a good example
of a capture going stale while the code that trusted it kept looking fine.

## The obvious next tool

`/v1/social/users/me/stats` is captured and unimplemented, and a live run showed
`/v2/users/me` has no level at all. That makes it the next thing worth adding:
`playtomic_get_stats`, read-only.

`/v1/tenants` is the other one: `search_open_matches` needs a club id, and there
is no way to find one from inside conduit today.

A live match also showed each player inside `teams` carries a `level_value`, so
the level does exist on that route — but exposing another player's level means
exposing a named third party, which this connector does not do.

## Not implemented on purpose

`Discovery/Tenants`, `Places autocomplete` and the experimental
matches-by-created-at route exist upstream and are left out until
the two read paths above are proven against a real account.
