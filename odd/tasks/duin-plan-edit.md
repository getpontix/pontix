# DUIN plan detail and plan editing

## Objective

Let the member read the exercises of one of their training plans and change
those plans (add, remove or adjust exercises) from the assistant, using the
exercise catalogue to pick what to add.

## Problem and why

`duin_list_plans` returns names and exercise counts only, so the assistant
cannot judge or improve a plan without going around the tools. Editing is not
supported at all; no capture of the plan-edit endpoints exists yet.

## Evidence

- Plan detail is already in the live `GET /mwa/api/workouts/v1.1/available-plans`
  response: each plan carries `plannedExercises[]` with `activity` (id, name,
  category, muscleMapping) and `sets[]` (`setType`, `numberOfReps`, `duration`,
  `weight`). Seen live 2026-11-18.
- The edit endpoints are unknown: the existing captures (Bruno collection
  `_captures/`) hold no PUT/POST/DELETE for plans.

## Scope

- In: `duin_get_plan` (read); a capture of editing a USER_OWN plan in My DUIN
  iOS; write tools for the member's own plans (add, remove, change sets/reps)
  once the capture confirms the endpoints; tests, scrubbed fixtures, docs.
- Out: trainer-assigned and gym plans (not editable upstream), creating
  workouts/logging sessions.

## Constraints

- Writes only on plans the API marks `editable: true` (USER_OWN).
- Write tools are not read-only and must say exactly what they change.
- Fixtures scrubbed per `adapters/duin/src/__fixtures__/README.md`.
- TDD: off. Runner: `pnpm --filter @pontix/adapter-duin test`.
- Delivery strategy: `ask-on-risk`.

## Tasks

- [x] T1 `duin_get_plan`: one plan by id with its exercises (name, activity id,
  category, main muscles) and sets (type, reps or duration, weight).
  Route: delegated direct (writer trigger: tool, mappers, shapes, tests, docs).
- [x] T2 Capture plan editing in My DUIN iOS (owner edits a plan while
  Proxyman records): add an exercise, change its sets/reps, remove it.
- [x] T3 Write tools from the T2 capture, gated to editable plans.
  Route: delegated direct (writer trigger: shared helper, three tools, tests,
  docs).
- [x] T4 Live verification on the owner's plan, then restore it.

## Acceptance

- `duin_get_plan` returns the real exercises of "Día A" and "Día B".
- An exercise found with `duin_search_activities` can be added to and removed
  from a USER_OWN plan; non-editable plans are refused.
- Adapter tests, typecheck and build pass.

## Progress

- 2026-11-18: branch `feat/duin-plan-edit` from `main` (`104944a`).

- 2026-11-18: T1 done (route: delegated direct, one writer). `duin_get_plan`
  reads one plan from the same available-plans call (shared
  `src/available-plans.ts`); unknown id is `invalid_input` (no not-found code
  exists). Muscles: top three by weight. Sets drop null fields; distance, speed
  and incline are not returned (units unconfirmed). Evidence: adapter-duin
  tests 147 passed, typecheck and build clean, cli tests 176 passed; live check
  returned the real exercises and sets of "Día A" (8 exercises) and "Día B"
  (8 exercises).

- 2026-11-18: T1 reviewed (medium, 1 lens) and approved; advisories: silent
  empty plannedExercise id and silent empty exercises/sets in `get-plan.ts`.
  T2 postponed by the owner to 2026-11-19; Proxyman recording stopped.

- 2026-11-19: T2 captured. Editing is one full-replace call:
  `POST /mwa/api/workouts/v1.0/personal-plans/{planId}?measurementSystem=METRIC`
  with the eGym bearer and body `{ name, exercises[] }`, answered `200` with an
  empty body. Each exercise is `{ id, activityId, sets[] }`; existing ones keep
  their `plannedExercise` id, a new one carries a client-made id (the app used a
  millisecond timestamp). Sets: `REP_BASED` `{ setType, numberOfReps, weight,
  sideMode, ... }` or `TIME_BASED` `{ setType, duration }` in seconds; unused
  fields are sent as null. Removing an exercise means sending the list without
  it; no PUT, PATCH or DELETE was seen. The app sent `weight: 0` for existing
  sets. The owner's save added "Curl de bíceps predicador en máquina"
  (activity 2530, 2×15 at 50 kg) to "Día B"; a live re-read shows the 9
  exercises with the earlier reps unchanged (weights not re-checked).

- 2026-11-19: T3 done. `duin_add_plan_exercise`, `duin_remove_plan_exercise`
  and `duin_set_plan_exercise_sets` (`readOnly: false`, registered only with
  `--allow-writes`) share `src/plan-edit.ts`: read the plan, refuse
  `editable !== true` with `not_supported`, unknown plan or planned exercise
  with `invalid_input` (all before any POST), apply one change, POST the whole
  plan, re-read and return the `duin_get_plan` shape. Untouched sets round-trip
  every field as read (nulls and `distance` included); a new exercise gets a
  `Date.now()` id. Not repeatable on 5xx/timeout (`outcome_unknown`).
  Evidence: adapter-duin tests 166 passed (19 new), typecheck and build clean,
  cli tests 176 passed; parent spot check: adapter tests 166 passed. Risk for
  T4: if the live POST answers 400, drop the passed-through `distance` first.

- 2026-11-19: T3 committed as `30e0ba3`; RDD (base `388267e`, 616 lines,
  `slice_budget_reached`): medium, 1 lens, granted, approved and acknowledged.
  Advisories: round-trip test compares against its own fixture; a failed
  re-read after a successful POST surfaces as an error although the write
  landed; `editable: null` refusal untested; removing the last exercise is
  allowed.

- 2026-11-19: T4 done live on "Día B" (built tools, owner's credentials).
  First POST answered 400 `exercises[1].sets[0].weight-empty`: the service
  reads a strength set without weight as `weight: null` but refuses null back;
  the app sends 0 and the service reads it back as null. Fixed in `82a0ebf`
  (`writableSet` in `src/plan-edit.ts`, tests 167 passed, typecheck and build
  clean). Then: `set_plan_exercise_sets` (curl 3x12 @50), `remove_plan_exercise`,
  `add_plan_exercise` (curl 2x15 @50, restored) each succeeded, and after every
  step the raw upstream data of the other 8 exercises (ids, activity ids, sets)
  was deep-equal to the snapshot taken before. Each plan read takes ~30 s, so
  one edit takes about a minute. The curl's plannedExerciseId changed on re-add.

## Next step

Feature complete. To use the tools from Claude, the MCP server needs
`--allow-writes` (owner decision) and a session restart. Optional follow-ups
from review: re-read failure after a landed write; `editable: null` test.
