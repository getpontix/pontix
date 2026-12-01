# Panel: confirm field names in the background

## Objective
After a person connects or checks a connector with undocumented field names, the panel confirms those names without making them wait, without recording a passing hiccup as a broken connector, and without needing a separate step after a browser sign-in.

## Problem
- The capture runs inside `POST /api/modules/:id/check` and `POST /api/modules/:id/login` (`packages/panel/src/server.ts` `confirmationFor`), so the response waits up to 60 s.
- `interpretCapture` (`packages/panel/src/confirmations.ts`) records any failed login or tool as `ok: false`, including a network error, a 5xx, a rate limit or an expired session. The panel then shows "could not confirm" for a connector that works.
- The OAuth callback and the interactive (browser) login store the credential but never confirm, so after Connect the warning stays until the person presses Check.

## Why
"Nothing done from the console": the panel should show a truthful state on its own. A false "could not confirm" sends someone to debug a working connector.

## Scope
- `packages/cli/src/capture.ts`: the report carries the failure's `PontixError` code next to the free-text problem.
- `packages/panel/src/confirmations.ts`: an outcome whose failures are all transient (`upstream_unavailable`, `rate_limited`, `auth_required`, `auth_failed`, `outcome_unknown`) is not recorded. Only a failure that says something about the field names (`upstream_changed`, `not_supported`, `invalid_input`, or a mapping failure) is.
- `packages/panel/src/server.ts`: `confirmationFor` starts the capture in the background (one run per module and account at a time) and the response says `confirming: true`. The modules list reports a running confirmation.
- `packages/panel/src/web`: the check result shows "Confirming field names…" and the panel refreshes the module until the run ends (bounded).
- After a successful OAuth callback or interactive login, the same background confirmation starts.

Out of scope: confirming after a form-field Connect (that still happens on the first Check).

## Constraints
- Capture stays read-only and skips tools that need input (already the case).
- No new dependencies. English UI copy, neutral Spanish ("tú") in i18n.

## Tasks
- [x] T1 — capture report carries error codes; transient failures are not recorded (route: delegated direct, writer trigger: capture.ts + confirmations.ts + tests)
- [x] T2 — background confirmation: non-blocking routes, in-flight state in the modules list, client "confirming" state with bounded refresh (route: delegated direct, writer trigger: server.ts + web/main.ts + i18n + views + tests)
- [x] T3 — start the confirmation after a successful OAuth callback and interactive login (route: delegated direct, same writer as T2)

## Acceptance criteria
- A capture that fails only with a transient code leaves the stored confirmation unchanged.
- A capture with an `upstream_changed` failure is still recorded as `ok: false` with the tool and problem.
- `POST /check` and `POST /login` answer without waiting for the capture; the modules list shows the run, then its outcome.
- A browser sign-in that succeeds starts a confirmation with no further click.

## Checks
`pnpm -r build`, `pnpm -r typecheck`, `pnpm --filter @pontix/cli test`, `pnpm --filter @pontix/panel test`.

## TDD
Mode: off (no project/session setting); ordinary functional checks per task. Runner: vitest via `pnpm --filter <pkg> test`.

## Delivery
Forecast ~450 authored lines across T1–T3; strategy `ask-on-risk`. Branch `feat/connect-followups` (one PR, at the owner's request, together with the Mercadona rotation probe note b323640).

## Progress
- 2026-12-01 Document created after mapping.
- 2026-12-01 T1 done. Classification: a failure with NO code is recordable, not transient. Evidence: mapping failures are coded `upstream_changed` (`packages/core/src/mapper.ts:316,354`, `upstream_changed` in `http.ts:124`), HTTP/network failures are coded (`http.ts:160-270`), but a tool whose output fails its own zod schema (e.g. `adapters/*/src/tools/*.ts` `.parse(applyMapper(...))`) throws a plain ZodError with no code, and that is about the response shape. Checks: build ok, typecheck ok, cli 300 passed, panel 409 passed. Commit: see git log (`feat(panel): ...`).
- 2026-12-01 T2 done. `BackgroundConfirmations` (`packages/panel/src/confirming.ts`) keyed `${id}@${slot}`; `confirmationFor` starts the run and answers `confirming: true`; `GET /api/modules` and the credentials save mark a running module `confirming: true`; the client shows "Confirming field names…" and polls every 2 s up to 35 times (`watchConfirming`), keeping the open row. `createPanel` exposes `confirmationsIdle()` for tests. Errors in the run are logged to stderr, never rejected. Checks: build ok, typecheck ok, cli 300 passed, panel 414 passed. Commit: see git log.
- 2026-12-01 T3 done. `finishSignIn` starts the background confirmation after `secrets.set`; `LoginSessions.start` takes an `onSuccess` hook fired when the CLI login's `done` event is ok, which the interactive-login route uses. Neither fires on a refused or failed sign-in. Tests in `packages/panel/src/confirm-after-sign-in.test.ts`. Open: the page only learns of an OAuth-callback run when it next loads the modules list (the callback happens in another tab); the page-side watch then follows it. Checks: build ok, typecheck ok, cli 300 passed, panel 418 passed. Commit: see git log.
- 2026-12-01 Commits: T1 5c0282e, T2 f2bb856, T3 cadac7f. Native review over b323640..cadac7f: medium, consent granted, one lens (reliability), approved and acknowledged (lineage review-802eae10f4ed7647). Two non-blocking advisories fixed in a follow-up commit: `confirmationsIdle` could resolve before a sign-in's run started (`BackgroundConfirmations.track`), and a failed refresh in `watchConfirming` could become an unhandled rejection (caught; the next poll retries). Panel 420 passed, typecheck clean. Fix commit 9c53be9 assessed medium, under_budget (no review due).
