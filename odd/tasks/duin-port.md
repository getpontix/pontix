# Port the DUIN connector onto current main, verified against real captures

## Objective

Bring the DUIN connector (an eGym / NetPulse white-label gym connector, built on
the old pre-rename `feat/duin-connector` branch) onto current `main`, update it
from `@conduit` to `@pontix`, reconcile it with the current adapter contract,
and verify its mappers against **real captured API responses** so it can ship
with a `verifiedAt`.

## Source material (READ-ONLY — never modify or delete)

- The old branch `feat/duin-connector`: the adapter was built and reviewed there
  (14 commits, pre-rename). Its files are now in this working tree under
  `adapters/duin/` (brought with `git checkout feat/duin-connector -- adapters/duin`).
- `~/Proyectos/Personal/ravletics/` — sibling project (monorepo, has
  `openapi.json` / `openspec`).
- `~/Proyectos/Bruno Apis/Ravletics-DUIN-Bruno/` — Bruno API collection with
  live-captured traffic (Proxyman, My DUIN 4.1 iOS). `_captures/` has real HAR:
  `egym-plans.har` (available-plans, ~1.2 MB 200 response), `egym-activities.har`,
  plus CSV inventories. README documents the real model: host
  `duetsport.netpulse.com`, **session-cookie auth** (not bearer), the login flow,
  and a table of live-confirmed endpoints.

These are other projects; we only read from them. Nothing there is edited or
deleted. Captured responses hold a real account, so any fixture derived from them
is **scrubbed** of personal data before it enters this repo.

## Problem / why

DUIN was finished on the old branch (T1–T8 done), but two things block shipping:
1. It is pre-rename (`@conduit/core`, `CONDUIT_DUIN_*`, `conduit` CLI) and 94
   commits behind main, so it neither compiles nor matches the current adapter
   contract.
2. It has no `verifiedAt`: its fixtures are **hypotheses** (guessed shapes). The
   Bruno HAR captures are the real responses that settle the mappings — at least
   for plans and activities; workouts may still be unconfirmed.

## Scope

- Port `adapters/duin/**` to current `main`: `@conduit/core` → `@pontix/core`,
  `CONDUIT_` → `PONTIX_`, CLI references, `package.json` name/deps, and any
  adapter-contract drift (defineAdapter, HttpClient, AuthFlow, mappers,
  PontixError, etc.) — reconciled against a current adapter (wallapop/mercadona).
- Verify `list-plans` and `search-activities` mappers against the real HAR
  captures; fix mismatches. Replace the hypothesis fixtures with real, **scrubbed**
  captures. Assess `list-workouts` against whatever real data exists; if none,
  keep it honest (no `verifiedAt` claim it cannot back).
- Keep DUIN's conventions matching this project's other adapters.
- Out of scope: changing `@pontix/core`; any write to ravletics or the Bruno
  collection; a live capture run (use the existing captures).

## Tasks

- [x] T1 — Map the delta: contract drift (duin vs current `@pontix/core/adapter`
      + a current adapter) and the real response shapes in the HAR captures.
      (Delegated, read-only.)
- [x] T2 — Port the adapter: rename + contract reconciliation so it builds and
      typechecks against current main.
- [x] T3 — Verify mappers against the real captures; fix mismatches; replace the
      hypothesis fixtures with scrubbed real ones; adapter tests green.
- [x] T4 — `verifiedAt` for the surfaces the captures actually confirm; keep the
      rest honest. Docs (README, `docs/connectors.md`, `.env.example`).
- [x] T5 — `pnpm build && typecheck && test` and `pnpm -r test` green.

## Acceptance criteria

- `pontix inspect` lists `duin`; `adapters/duin` builds, typechecks, and its
  tests pass; `pnpm -r test` stays green.
- `list-plans` and `search-activities` mappers match the real HAR responses;
  fixtures carry no real personal data.
- `verifiedAt` is set only for what the captures confirm.

## Delivery

Branch `feat/duin` off current `main`. Strategy `ask-on-risk`. Work-unit commits
per task; PR to `main` is the owner's decision.

## Progress

- 2026-11-16: branch `feat/duin` created off main; `adapters/duin/**` (21 files,
  13 referencing `conduit`) brought into the working tree from
  `feat/duin-connector`. Real captures located in the Bruno collection. Mapping
  delegated.
- 2026-11-17: live re-capture (Proxyman, My DUIN iOS, this owner's account) —
  the Bruno HAR was stale. Live findings settle all three surfaces:
  - **Plans**: `GET mwa-api.int.api.egym.com/mwa/api/workouts/v1.1/available-plans`
    (was v1.0 in Bruno — version bumped). Bare array. Entry keys: `id, name,
    groupType (USER_OWN|…), editable(bool), deletable(bool), exerciseValueSource,
    gym, imageUrl, labels, plannedExercises[], type`. `editable`/`deletable` DO
    carry signal: USER_OWN plans are `true`, gym plans `false` (Bruno showed all
    false only because that account owned no plans). Query: `gymLocationId`,
    `measurementSystem`, `locale`.
  - **Activities**: `GET …/mwa/api/workouts/v2.0/activities` → envelope
    `{count, page, nextPageToken, categories[], items[]}`; item `{activityId,
    name(locale dict), category, difficulty, met(nullable)}`. Query:
    `gymLocationId, locale, name, category, page, pageSize`.
  - **Workouts**: `GET …/mwa/api/workouts/v1.0/workouts` → **200, REAL** (not a
    wrong endpoint). Bare array. Entry: `{completedAt (ISO local), timezone,
    templateGroupId?, workoutPlanName?, workoutPlanImageUrl?, workoutPlanGroupType?,
    exercises[]}`. Query: `completedBefore, completedAfter, gymLocationId,
    measurementSystem, locale`. So workouts ships verified too — no stub.
  - Auth: egym host returns 401 then 200 after refresh (bearer-token refresh
    flow visible), so confirm the auth mechanism against the request headers
    during the port rather than assuming cookie-only.
  - Scrubbed captures saved for fixtures (see T3). Scrubbed: the exerciser and
    gym-location UUIDs, trainer/owner UUIDs, numeric plan and workout ids, the
    owner's own plan names, every URL, set weights and workout dates. (The
    values themselves are deliberately not recorded here.)
- 2026-11-17: port done on `feat/duin` (T1-T5). Commits: `e1a98cb` rename and
  contract, `6a09696` live shapes + fixtures + verifiedAt, docs commit after it.
  Decisions: no boolean coercion exists in core, so `editable`/`deletable` are
  read off the raw row in `list-plans.ts` and passed to `applyMapper` as extras
  (`text` drops a boolean, `present` answers true for `false`); workouts have no
  id and no workout-level duration, so the summary carries `completedAt` (local
  wall clock) + `timezone` + plan name/kind + exercise count and the window is
  applied in the entry's own zone; the workout/plan lists are bare arrays so
  their page mappers were dropped. Evidence: `pnpm --filter @pontix/adapter-duin
  test` 130 passed; `pnpm -r test` all packages green (core 222, mercadona 32,
  gcal 133, duin 130, wallapop 27, mcp-runtime 76, panel 225, cli 166);
  `pnpm build` and `pnpm typecheck` exit 0; `pontix inspect` lists `duin` with
  `verifiedAt` 2026-11-17 and three tools.
- 2026-11-18: live end-to-end verification. Credentials entered in the panel
  (encrypted in `~/.config/pontix/secrets.json`); `pontix check duin` returned
  `{ "module": "duin", "ok": true }`, so the real NetPulse login + eGym token
  fetch both succeed with the stored credentials. This also settles the
  `baggage: client_id=egym` question: the adapter does NOT send it and the
  service accepted login and the token route anyway, so the header is not
  required. MCP wiring: removed the dead `conduit` server (pointed at the old
  `conduit-mcp` repo); the `pontix` MCP server (serves every installed module
  from the same secret store) is configured and connects. Its tools load into a
  Claude Code session at startup, so a session restart is needed to expose
  `mcp__pontix__duin_*` for in-chat use.
- 2026-11-18: first in-chat use of `duin_list_workouts` failed with 400 on
  every window. Live probe: the route answers `completedBefore-wrongFormat` to
  `toISOString()`'s millisecond fraction and 200 to the same instant without it
  (the app sends `2026-11-22T23:00:00Z`). Fix: `toQueryInstant` sends whole
  seconds, `from` floored and `to` ceiled so 23:59:59 connected-app entries
  stay inside. The old test had pinned the wrong format. Evidence: duin tests
  131 passed, typecheck and build exit 0, live run of the built tool returned
  1 workout for 2026-11-17 and 33 for the default window, `undated` 0.
- Still not re-captured: the NetPulse login and eGym token response shapes; the
  `search_activities` category filter was only exercised with an empty value.

## Next step

Owner decides on push / PR. Nothing has been pushed.
