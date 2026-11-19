# Fixtures

Files named `*.capture.json` are trimmed copies of live responses, recorded on
2026-11-17 from one account at one gym, then **scrubbed**:

| File | Endpoint | Shape |
| --- | --- | --- |
| `plans.capture.json` | `GET /mwa/api/workouts/v1.1/available-plans` | bare array; one plan of each kind (`USER_OWN`, `TRAINER_ASSIGNED`, `BRAND_SPECIFIC`) |
| `activities.capture.json` | `GET /mwa/api/workouts/v2.0/activities` | envelope `{ count, page, nextPageToken, categories, items }`; one row with `met: null`, one with an English-only name |
| `plan-edit.request.capture.json` | `POST /mwa/api/workouts/v1.0/personal-plans/{planId}` (request body) | `{ name, exercises[] }`, each `{ id, activityId, sets[] }`; the body the app sent to save a plan, rebuilt from the scrubbed plan in `plans.capture.json` (the reply is an empty `200`) |
| `workouts.capture.json` | `GET /mwa/api/workouts/v1.0/workouts` | bare array; two connected-app entries with no plan, one plan workout |

Key names and structure are the real ones. Lists are cut to a few entries (the
plans response is about 1.3 MB) and each catalogue activity is cut to a few
representative keys, so counts such as `exerciseCount` describe the fixture and
not the account.

## What was scrubbed

Workout history is health data, and the account behind it is a real person's.
Replaced with synthetic but well-formed values: every UUID (exerciser, gym
location, trainers, owners), every numeric plan and workout id, the member's own
plan names, every URL (kept only as `https://cdn.example/<file>`), set weights
and distances, and workout dates (shifted back 30 days). No token or cookie was
ever in these bodies; `Authorization` is a request header and is not recorded.

## Adding or refreshing one

Capture with `pontix capture duin` against your own account, trim it, scrub it
the same way, and `rg` the result for your own id, gym id and plan names before
it is committed. Never commit a response as it came.
