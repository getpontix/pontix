# @conduit/adapter-playtomic

Status: **`get_player` verified against a live account** (2026-09-08).
`list_upcoming_matches` reaches the service and returns cleanly; its mappers are
still unverified, because the account had no upcoming matches when it was run
and there was nothing to learn from.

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

### What one live run already settled

- `/v2/users/me` returns **33 keys and none is a level or a rating**. Playtomic
  publishes that on `/v1/social/users/me/stats`, so `level` was removed from
  `get_player` rather than left in place always returning null. A field that
  can never be populated is worse than a missing one.
- The player's real names are `user_id`, `full_name`, `email`, `gender` — the
  candidate lists for those are collapsed and the tolerance is gone. If
  Playtomic renames one, the drift report names the new key and the fix is one
  line of `mappers.json`.
- `venue` on a match answered from a **flat `tenant_name`** at the top level,
  not from the nested `tenant.name` the mapper tries first. The nested spelling
  is kept because another route may still use it.

## The obvious next tool

`/v1/social/users/me/stats` is captured and unimplemented, and one live run
showed it is where the player's level lives. That makes it the next thing worth
adding: `playtomic_get_stats`, read-only, with the level and whatever else that
route publishes.

## Not implemented on purpose

`Discovery/Tenants`, `Places autocomplete` and the experimental
matches-by-created-at route exist upstream and are left out until
the two read paths above are proven against a real account.
