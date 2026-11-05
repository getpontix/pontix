# @conduit/adapter-duin

Status: **in progress**. It signs in and has three tools. No request has been
captured against a real account, so `verifiedAt` is unset. The field names
behind `duin_list_workouts` are unverified candidates; the plan and activity
names came off a real capture, but `conduit capture duin` has not confirmed
them either.
The research behind it is in `docs/research/duin-egym.md`.

- Source kind: `private_api` — undocumented endpoints, expect breakage.
- Access: read-only, with your own My DUIN account, rate limited.
- Backends: the gym chain's NetPulse host (login, and the token eGym accepts)
  and eGym's `mwa-api` (catalogue, plans, workouts). The NetPulse session cookie
  is never sent to eGym.

## Credentials

| Variable | Required | Notes |
| --- | --- | --- |
| `CONDUIT_DUIN_EMAIL` | yes | Your own account |
| `CONDUIT_DUIN_PASSWORD` | yes | Stays in your environment, never in the repo |
| `CONDUIT_DUIN_BASE_URL` | no | NetPulse host override. Testing only — decides where your credentials are sent |
| `CONDUIT_DUIN_EGYM_BASE_URL` | no | eGym `mwa-api` host override. Testing only — decides where your access token is sent |

## Tools

All read-only. Two are about your own data; the catalogue search is about
eGym's.

| Tool | Returns |
| --- | --- |
| `duin_list_workouts` | Your workouts in a date range (default: the last 30 days), most recent first: id, when completed, name, duration and exercise count. `limit` defaults to 20 (at most 100) and the result says how many the window held, because the service sends the whole window in one response and this tool does the bounding. No per-set detail. |
| `duin_list_plans` | The plans you can start: id, name, kind (`USER_OWN`, `TRAINER_ASSIGNED` or `BRAND_SPECIFIC`), where its exercise values come from, how many exercises it holds, and whether you may edit (`editable`) or delete (`deletable`) it. Your own plans come first, then those a trainer assigned, then the gym's catalogue, and `groups` counts each kind so the catalogue is not listed to be counted. Optional `groupType` filter; `limit` defaults to 20 (at most 100). The service sends about 1.2 MB, almost all of it exercise detail, which is dropped. `editable` and `deletable` are `true`, `false` or `null`, and `null` is a third answer: the service said nothing, which is not the same as no. |
| `duin_search_activities` | A search of eGym's exercise catalogue: id, name, `category`, difficulty and met value. Optional `name` (part of a name, at most 100 characters) and `category` filter. One page per call: `page` counts from 0, `limit` defaults to 20 (at most 50), and the result carries `total` (null when the service did not say), `returned` and `hasMore`. No description, images, videos, muscles or equipment. |

### Reading `duin_search_activities`

- **The `category` filter and the `category` on a row are different
  vocabularies.** The filter takes `STRENGTH`, `COORDINATION`, `MOBILITY` or
  `FITNESS_CLASS`; a row answers `FREE_WEIGHTS`, `EGYM_MACHINE`, `TREADMILL` and
  similar. A `STRENGTH` search that returns `FREE_WEIGHTS` rows is the filter
  working. The row keeps the service's name for it rather than being renamed out
  of sight of where it came from.
- **The catalogue is eGym's whole exercise line, not your gym's inventory.** It
  lists smart machines your gym does not own. A result here is not evidence that
  the gym has it.
- **`hasMore` is the service's own next-page token and nothing else**, never
  arithmetic over `total`. It can be false while `total` is far above the rows
  in hand, and that is the ordinary last page of a large result. The cost is
  stated: if the service renames that key, `hasMore` goes false and paging stops
  after the first page, with nothing in the output saying so.
  `conduit capture duin` reports which candidate key each field hit, which is
  where that drift would show.
- **It is the only cached tool: one hour**, keyed by the input, so each page and
  filter is cached on its own. That is right here because this is eGym's static
  exercise library, and nothing the member does makes it stale. It would be
  wrong for `duin_list_workouts` and `duin_list_plans`, which are the member's
  own data: someone who logs a session or makes a plan asks about it straight
  away, so neither is cached.

## Implementation notes

Record real request/response pairs as fixtures under `src/__fixtures__/` before
writing a mapper, with real key names and invented values: workout history is
health data. Every response is parsed into `src/shapes.ts`, so an upstream
change fails loudly instead of returning silent garbage.
