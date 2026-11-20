# @pontix/adapter-mercadona

Status: **field names unconfirmed.** The login flow came from a captured request
that ran, so authentication works. The mappers have never met a response: both
fixtures are `*.hypothesis.json` and every field still carries a list of
candidate spellings, because nobody knows which one is real.

One `pontix capture mercadona --env-file <path>` run against a real account
settles it, and `--write` collapses the lists. It reports key names and never a
value, so it is safe to point at your own account.

- Source kind: `private_api` — undocumented endpoints, expect breakage.
- Access: read-only, with your own account credentials, rate limited.
- Base URL: `https://tienda.mercadona.es/api`

## Credentials

| Variable | Required | Notes |
| --- | --- | --- |
| `PONTIX_MERCADONA_EMAIL` | yes | Your own account |
| `PONTIX_MERCADONA_PASSWORD` | yes | Stays in your environment, never in the repo |
| `PONTIX_MERCADONA_BASE_URL` | no | **Testing only.** Overrides the API host — which is the host your credentials are sent to. Leave it unset unless you are pointing the connector at a stub you control. |

Extra accounts use the `__NAME` suffix on every variable (`PONTIX_MERCADONA_EMAIL__MARIA`); see the [CLI README](../../packages/cli/README.md#several-accounts-of-one-service).

## Tools

| Tool | Read-only | Cache |
| --- | --- | --- |
| `mercadona_get_customer` | yes | 5 min |
| `mercadona_list_orders` | yes | 2 min |

## Authentication

`POST /auth/tokens/` with `{ username, password }` returns an access token and
a customer id; every data path is scoped by that id, so both travel together as
the session token.

Mercadona publishes no expiry and no refresh endpoint, so this adapter is the
**reactive** case: `renew` is deliberately absent, a rejected token is recovered
with a full login, and a rejected login is terminal (`auth_required`) rather
than retried forever. All of that lives in `@pontix/core`; see
`docs/architecture.md`.

## Before you trust the output

The collection this adapter was built from recorded **requests but not
responses**. The login envelope and every field name in `mappers.json` are
therefore best guesses, tolerant of several naming variants rather than pinned
to one.

That is a deliberate, temporary state, and it fails honestly: a shape that does
not match raises `upstream_changed` listing the keys the upstream actually sent
(keys only — order payloads carry names, addresses and payment details).

To finish the adapter:

1. Run `pontix serve mercadona` and call each tool once.
2. If a call raises `upstream_changed`, the message names the real keys.
3. Record the scrubbed response under `src/__fixtures__/`, drop the
   `.hypothesis` suffix, and collapse the candidate lists in `mappers.json` to
   the names that hit.

## Not implemented on purpose

`Cart`, `Change Postal Code` and `Payment Cards` exist upstream and are all
write-capable. They stay out until the read paths are proven, and would need
`--allow-writes` even then.
