# @conduit/adapter-duin

Status: **in progress**. It signs in and has two tools; no request has been
captured against a real account, so `verifiedAt` is unset and the field names a
workout is read from are unverified.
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

All read-only, and all about your own data.

| Tool | Returns |
| --- | --- |
| `duin_list_workouts` | Your workouts in a date range (default: the last 30 days), most recent first: id, when completed, name, duration and exercise count. `limit` defaults to 20 (at most 100) and the result says how many the window held, because the service sends the whole window in one response and this tool does the bounding. No per-set detail. |
| `duin_list_plans` | The plans you can start: id, name, kind (`USER_OWN`, `TRAINER_ASSIGNED` or `BRAND_SPECIFIC`), where its exercise values come from and how many exercises it holds. Your own plans come first, then those a trainer assigned, then the gym's catalogue, and `groups` counts each kind so the catalogue is not listed to be counted. Optional `groupType` filter; `limit` defaults to 20 (at most 100). The service sends about 1.2 MB, almost all of it exercise detail, which is dropped. Whether a plan can be edited or deleted is not reported yet. |

Planned: a search of your gym's exercise catalogue.

## Implementation notes

Record real request/response pairs as fixtures under `src/__fixtures__/` before
writing a mapper, with real key names and invented values: workout history is
health data. Every response is parsed into `src/shapes.ts`, so an upstream
change fails loudly instead of returning silent garbage.
