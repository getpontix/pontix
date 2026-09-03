# @conduit/adapter-playtomic

Status: **auth verified against a stub, mappers unverified against a live
account.** The authentication flow, the tool surface and the mappers are
implemented and tested; nobody has run them against Playtomic yet.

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
| `playtomic.get_player` | yes | 5 min |
| `playtomic.list_upcoming_matches` | yes | 2 min |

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

1. Run `conduit serve playtomic --env-file <path>` and call each tool once.
2. If a call raises `upstream_changed`, the message names the real keys.
3. Record the scrubbed response under `src/__fixtures__/`, drop the
   `.hypothesis` suffix, and collapse the candidate lists in `src/schema.ts`.

## Not implemented on purpose

`Discovery/Tenants`, `Places autocomplete`, the player stats route and the
experimental matches-by-created-at route exist upstream and are left out until
the two read paths above are proven against a real account.
