# Field names confirmed from the panel

## Objective
The panel's "field names unconfirmed" warning only appears where it is true, and a person clears it by connecting an account, never by running `pontix capture` in a terminal.

## Problem
- The warning shows whenever an adapter declares no `verifiedAt`, regardless of source kind. Telegram (`official_api`, typed through mtcute, no `mappers.json`, live-checked 2026-11-25) shows it as a false positive.
- The warning tells the person to run `pontix capture <module>`, with the placeholder unfilled, contradicting the "nothing from the console" goal.
- On a module with missing credentials it reads as something to fix now, while nothing can be confirmed until an account is connected.

## Why
`verifiedAt` (packages/core/src/adapter.ts) is a claim about field names that are guesses because an undocumented API publishes no schema. An official API publishes one; the guess does not exist there.

## Scope
- T1: the panel shows the unconfirmed badge and note only for `private_api` and `browser_automation` modules without `verifiedAt`. `official_api` and `authorized_export` never show it.
- T2: for a module that still shows it, the panel confirms field names itself against a connected account: it runs a read-only capture (`pontix capture <id> [--account]`, never `--write`) through the CLI, the same way `checkModule` runs `pontix check`, and records the outcome locally (date + account, per module). A confirmed module shows "field names confirmed with your account on {date}"; a failed confirmation names the tool and problem; a module with no connected account shows a mild "confirmed when you connect an account" note instead of the warning. No terminal command appears in the copy.

## Constraints
- Capture stays read-only; it never writes `mappers.json` from the panel.
- The published `verifiedAt` stays the maintainer's evidence claim; the local confirmation is a separate, per-install fact and is labelled as such.
- English artifacts; Spanish copy in i18n stays neutral/professional.

## Tasks
- [x] T1 — hide the warning for official and export sources (route: delegated direct, panel view + i18n + tests are 2+ non-trivial files)
- [x] T2 — confirm field names from the panel on connect (route: delegated direct, panel server/modules/view/i18n/tests)

## Acceptance criteria
- Telegram's card shows no unconfirmed badge or note.
- Mercadona with missing credentials shows the mild note, no terminal command.
- After a successful connect/check of a private_api module without `verifiedAt`, the card shows the local confirmation date; a failed capture shows which tool failed.
- Panel test suite passes; typecheck passes.

## Checks
- `pnpm --filter @pontix/panel test`
- `pnpm -r typecheck` (or the repo's typecheck script)

## TDD
Mode: off (no project/session TDD setting found); ordinary functional checks run per task. Runner: vitest via `pnpm --filter <pkg> test`.

## Progress
- 2026-11-26: plan written on branch `feat/field-names-confirmed-from-panel`.
- 2026-11-26: T1 done (route: delegated direct, single writer). Badge and note only for private_api/browser_automation without verifiedAt. Checks: panel test 387 passed; pnpm -r typecheck clean. Commit: see git log (`fix(panel): warn about unconfirmed field names only for undocumented sources`).
- 2026-11-26: T2 done (route: delegated direct, single writer). `pontix capture --json` added (refuses `--write`); panel runs it after a passing check or browser login for private_api/browser_automation modules without verifiedAt, stores the outcome in `confirmations.json` (PONTIX_CONFIRMATIONS_FILE, atomic write), and the card renders four states. No record when capture proves nothing (unreadable, or every tool empty). Checks: panel test 404 passed; cli test 275 passed; pnpm -r typecheck clean. Commit: `feat(panel): confirm a connector's field names with the person's own account`.
- 2026-11-26: copy fix `06268f4` (upstream_changed no longer names a terminal command). Parent spot check: panel test 404 passed (one earlier run failed in the build step and passed on rerun).
- 2026-11-26: native review over 51dd63b..06268f4 — risk high, consent granted, four lenses, approved and acknowledged (lineage review-4fffaa2e0aca2947). Advisory only: capture runs inline after check (up to 60s more latency); a transient capture failure is persisted as "failed"; a module with zero read-only tools confirms on login alone; source-kind rule duplicated in the view; login UI does not redraw the confirmation.

## Next step
Try it with a real Mercadona account from the panel; then decide on the advisory follow-ups (run capture in the background, do not persist transient failures).
