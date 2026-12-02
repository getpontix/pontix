# @pontix/adapter-duin

Reads your own gym account on DUIN, a NetPulse white label whose training data
comes from eGym. DUIN publishes no API, so this talks to the endpoints the My
DUIN app uses.

Field names for the three data tools were confirmed on 2026-11-17 against one
live account at one gym (the v1.1 available-plans, v2.0 activities and v1.0
workouts responses, plus the opt-ins healthcheck), and the fixtures in
`src/__fixtures__/` are scrubbed copies of those responses. The two sign-in
responses (NetPulse login and the eGym token) come from earlier capture notes
and were not part of that run.

- Source kind: `private_api` — undocumented endpoints, expect breakage.
- Access: with your own My DUIN account, rate limited. Reads by default; three tools write to your own training plans (see Tools).
- Backends: the gym chain's NetPulse host (login, and the token eGym accepts)
  and eGym's `mwa-api` (catalogue, plans, workouts). The NetPulse session cookie
  is only the sign-in bootstrap and is never sent to eGym; every data call
  carries an `Authorization: Bearer` token.
- Package: `private: true`, discovered from a checkout of this repository and
  not installed from npm.

## Credentials

| Variable | Required | Notes |
| --- | --- | --- |
| `PONTIX_DUIN_EMAIL` | yes | Your own account |
| `PONTIX_DUIN_PASSWORD` | yes | Stays in your environment, never in the repo |
| `PONTIX_DUIN_BASE_URL` | no | NetPulse host override. Testing only — decides where your credentials are sent |
| `PONTIX_DUIN_EGYM_BASE_URL` | no | eGym `mwa-api` host override. Testing only — decides where your access token is sent |

Extra accounts use the `__NAME` suffix on every variable (`PONTIX_DUIN_EMAIL__MARIA`), or `pontix login duin --account maria`; see the [CLI README](../../packages/cli/README.md#several-accounts-of-one-service). Each account needs its own values, overrides included.

## Tools

The first four are read-only: three are about your own data, the catalogue
search is about eGym's. The last three **write** to your account: they change
your own training plans, and nothing else; the runtime leaves them
unregistered unless you start with `--allow-writes`.

| Tool | Returns |
| --- | --- |
| `duin_list_workouts` | Your workouts in a date range (default: the last 30 days), most recent first: when completed (the gym's local clock, with its `timezone`), the plan's name and kind when there was one, and exercise count. A session logged from a connected app such as Apple Health has no plan. The service sends no workout id and no workout-level duration, so neither is returned. `limit` defaults to 20 (at most 100) and the result says how many the window held, because the service sends the whole window in one response and this tool does the bounding. No per-set detail. |
| `duin_list_plans` | The plans you can start: id, name, kind (`USER_OWN`, `TRAINER_ASSIGNED` or `BRAND_SPECIFIC`), where its exercise values come from, how many exercises it holds, and whether you may edit (`editable`) or delete (`deletable`) it. Your own plans come first, then those a trainer assigned, then the gym's catalogue, and `groups` counts each kind so the catalogue is not listed to be counted. Optional `groupType` filter; `limit` defaults to 20 (at most 100). The service sends about 1.3 MB, almost all of it exercise detail, which is dropped. `editable` and `deletable` are `true`, `false` or `null`: `true` for your own plans and `false` for the gym's and a trainer's, and `null` is a third answer, the service said nothing, which is not the same as no. |
| `duin_get_plan` | One plan by `planId` (from `duin_list_plans`) with its exercises: name (Spanish, then English, then any language), the catalogue `activityId` (the `id` `duin_search_activities` returns), `category`, the three muscles it loads most (strongest first) and its sets: `type` (`REP_BASED` or `TIME_BASED`), `reps`, `durationSeconds` and `weightKg`, each omitted when the service sent null. Also `editable` and `deletable`. Distance, speed, incline and heart rate are not returned (their units were never confirmed). An id that is not among your plans is refused as `invalid_input`. No descriptions, images or videos. |
| `duin_search_activities` | A search of eGym's exercise catalogue: id, name, `category`, difficulty and met value. Optional `name` (part of a name, at most 100 characters) and `category` filter. One page per call: `page` counts from 0, `limit` defaults to 20 (at most 50), and the result carries `total` (null when the service did not say), `returned` and `hasMore`. No description, images, videos, muscles or equipment. |
| `duin_add_plan_exercise` | **Writes.** Appends one exercise to the end of one of your own plans. Takes `planId`, `activityId` (a number: the `id` `duin_search_activities` returns) and `sets` (1 to 20, each `{ reps, weightKg? }` or `{ durationSeconds }`; a missing weight is sent as 0). The service has no per-exercise call: it takes the whole plan, so the tool reads the plan, appends the exercise and sends everything back, then reads the plan again and returns it as `duin_get_plan` does. Existing exercises and their sets are sent exactly as read, fields this connector does not return included. The new exercise gets a numeric id made from the clock, as the app does. |
| `duin_remove_plan_exercise` | **Writes, and deletes data.** Removes one exercise and its sets from one of your own plans. Takes `planId` and `plannedExerciseId` (from `duin_get_plan`, not the catalogue id); an id the plan does not hold is `invalid_input`. Rewrites the whole plan without it and returns the plan read again. |
| `duin_set_plan_exercise_sets` | **Writes.** Replaces all the sets of one exercise in one of your own plans. Takes `planId`, `plannedExerciseId` and `sets` as above. The old sets are discarded, including recovery time, speed and the like, which the new ones do not carry. Rewrites the whole plan and returns it read again. |

### Writing plans

- **Only your own plans.** A plan whose `editable` is not exactly `true` (a
  trainer's, the gym's) is refused as `not_supported` before anything is sent.
- **Every write replaces the whole plan.** One `POST` carries the full list of
  exercises; a change that lands between the read and the write is overwritten.
  The result is read back from the service, so what it shows is what is saved.
- **Captured once, on 2026-11-19, from the iOS app.** Not yet exercised by this
  connector against the live service.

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
  `pontix capture duin` reports which candidate key each field hit, which is
  where that drift would show.
- **It is the only cached tool: one hour**, keyed by the input, so each page and
  filter is cached on its own. That is right here because this is eGym's static
  exercise library, and nothing the member does makes it stale. It would be
  wrong for `duin_list_workouts` and `duin_list_plans`, which are the member's
  own data: someone who logs a session or makes a plan asks about it straight
  away, so neither is cached.

## Implementation notes

Field names live in `mappers.json`, not in code, so a rename upstream is a data
fix. Every response is parsed into `src/shapes.ts`, so an upstream change fails
loudly instead of returning silent garbage.

- `editable` and `deletable` on a plan are read in code, not in `mappers.json`:
  the mapper vocabulary has no boolean coercion, and `text` and `present` would
  each erase the `false` that separates the gym's plans from yours.
- The workout and plan lists are bare arrays; anything else is reported as
  drift. The activity catalogue is the only enveloped response.
- Record real responses as fixtures under `src/__fixtures__/` with real key
  names and invented values: workout history is health data. See that
  directory's README for what is scrubbed.

## Upstream API notes

From live captures of the My DUIN iOS app (2026-11-17 to 2026-11-19). The two
sign-in responses come from earlier capture notes. Nothing here is documented.

**Sign-in, two hosts.**

1. `POST <netpulse>/np/exerciser/login`, form `username` + `password`, with
   `x-np-api-version: 1.5`, `x-np-app-version: 4.1` and a `MyDuetSports/4.1` user
   agent. The answer carries the exerciser `uuid` and `homeClubUuid` (the gym
   location every eGym read takes) and sets a `JSESSIONID` cookie.
2. `GET <netpulse>/np/micro-web-app/v1.0/exercisers/{uuid}/tokens/FLS` with that
   cookie returns the eGym bearer. `FLS` is the token kind the app asks for;
   nothing explains the name.
3. Data calls go to `mwa-api.int.api.egym.com` with `Authorization: Bearer`. The
   service publishes no expiry (about 20 minutes was seen once); an expired token
   answers 401 and the connector signs in again.
4. The `baggage: client_id=egym` header the app sends is not needed (login and the
   token route worked without it).

**eGym endpoints** (all under `/mwa/api`):

| Purpose | Request | Notes |
| --- | --- | --- |
| Healthcheck | `GET /users/v1.0/opt-ins` | Left unparsed |
| Plans | `GET /workouts/v1.1/available-plans?gymLocationId&measurementSystem=METRIC&locale` | Bare array, about 1.3 MB. v1.0 is stale. Entry: `id`, `name`, `groupType`, `editable`, `deletable`, `exerciseValueSource`, `gym`, `imageUrl`, `labels`, `plannedExercises[]`, `type`. `editable` and `deletable` carry signal: `true` for your own plans, `false` for the gym's |
| Activities | `GET /workouts/v2.0/activities?gymLocationId&locale&name&category&page&pageSize` | Envelope `{ count, page, nextPageToken, categories[], items[] }`; item `{ activityId, name (locale dict), category, difficulty, met (nullable) }`. The `category` filter was only exercised empty or with `STRENGTH` |
| Workouts | `GET /workouts/v1.0/workouts?completedAfter&completedBefore&gymLocationId&measurementSystem&locale` | Bare array; entry `{ completedAt (local ISO), timezone, templateGroupId?, workoutPlanName?, workoutPlanImageUrl?, workoutPlanGroupType?, exercises[] }`; no id |
| Plan save | `POST /workouts/v1.0/personal-plans/{planId}?measurementSystem=METRIC` | See below |

- **Instant format.** `completedBefore` and `completedAfter` take whole seconds
  (`2026-11-22T23:00:00Z`). A millisecond fraction is refused with 400
  `completedBefore-wrongFormat`.
- **Plan save** is one full replace: body `{ name, exercises[] }`, each exercise
  `{ id, activityId, sets[] }`, answered `200` with an empty body. An existing
  exercise keeps its `plannedExercise` id and a new one carries a client-made id (the
  app uses a millisecond timestamp). Sets are `REP_BASED` (`setType`,
  `numberOfReps`, `weight`, `sideMode`, ...) or `TIME_BASED` (`setType`,
  `duration` in seconds); unused fields are sent as null. Removing an exercise means
  sending the list without it; no PUT, PATCH or DELETE was seen.
- **Weight.** A strength set read without weight comes back `weight: null`, but a
  null is refused on save (400 `exercises[n].sets[n].weight-empty`). The app sends
  `0`, and the service reads it back as null.
- **Latency.** A plans read took about 30 seconds in the live check, so one edit
  (read, save, read) takes about a minute.
- **Unconfirmed.** Distance, speed and incline units; the NetPulse login and eGym
  token response shapes were not re-captured; behaviour of a save over a plan that
  changed in between.
