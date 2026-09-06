# @conduit/adapter-wallapop

Status: **stub**. Tool surface and normalised schema are defined; the upstream
calls are not implemented, and no request has been captured against the service
yet. `adapters/mercadona` is the pilot to copy from — it has a real
authentication flow. Come back here once you have recorded requests.

- Source kind: `private_api` — undocumented endpoints, expect breakage.
- Access: read-only, with your own account credentials, rate limited.

## Credentials

| Variable | Required | Notes |
| --- | --- | --- |
| `CONDUIT_WALLAPOP_EMAIL` | yes | Your own account |
| `CONDUIT_WALLAPOP_PASSWORD` | yes | Stays in your environment, never in the repo |

## Tools

| Tool | Read-only |
| --- | --- |
| `wallapop_search_listings` | yes |
| `wallapop_get_listing` | yes |

## Implementation notes

Record real request/response pairs as fixtures under `src/__fixtures__/` before
writing a mapper. Every response is parsed through `src/schema.ts`, so an
upstream change fails loudly instead of returning silent garbage.
