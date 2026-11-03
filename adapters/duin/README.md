# @conduit/adapter-duin

Status: **stub**. The connector does not authenticate yet and has no tools; no
request has been captured against a real account, so `verifiedAt` is unset.
The research behind it is in `docs/research/duin-egym.md`.

- Source kind: `private_api` — undocumented endpoints, expect breakage.
- Access: read-only, with your own My DUIN account, rate limited.
- Backends: the gym chain's NetPulse host (login, profile) and eGym's `mwa-api`
  (catalogue, plans, workouts).

## Credentials

| Variable | Required | Notes |
| --- | --- | --- |
| `CONDUIT_DUIN_EMAIL` | yes | Your own account |
| `CONDUIT_DUIN_PASSWORD` | yes | Stays in your environment, never in the repo |
| `CONDUIT_DUIN_BASE_URL` | no | NetPulse host override. Testing only — decides where your credentials are sent |
| `CONDUIT_DUIN_EGYM_BASE_URL` | no | eGym `mwa-api` host override. Testing only — decides where your access token is sent |

## Tools

None yet. Planned, all read-only: workouts completed in a date range, the plans
you can start, and a search of your gym's exercise catalogue.

## Implementation notes

Record real request/response pairs as fixtures under `src/__fixtures__/` before
writing a mapper, with real key names and invented values: workout history is
health data. Every response is parsed into `src/shapes.ts`, so an upstream
change fails loudly instead of returning silent garbage.
