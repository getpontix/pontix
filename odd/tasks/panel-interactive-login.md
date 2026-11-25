# Panel interactive login

## Objective

Let the operator connect a connector with an interactive sign-in (Telegram
first) entirely from the panel: accept the notice, enter what is asked, scan a
QR shown in the page, type a 2FA password, and see the row turn ready. No
terminal.

## Problem and why

Telegram's sign-in exists only as `pontix login telegram` in a terminal
(`odd/tasks/telegram-adapter.md`). The live check showed three frictions:
the terminal login does not find the store key unless
`PONTIX_SECRET_KEY_FILE` is exported; the panel offers an input for
`PONTIX_TELEGRAM_SESSION`, a value only the login can produce; and the owner
wants Pontix usable with almost no console. The login was built behind a
generic `LoginIO` (`say`, `ask`, `confirm`, `showQr`, `signal`), so a second
front end can drive it without rewriting it.

## Design

- **CLI machine mode**: `pontix login <id> --io=json` drives the same
  `interactiveLogin` through a `LoginIO` that writes one JSON event per line on
  stdout (`say`, `ask` with `secret`, `confirm`, `qr` with the payload, `done`
  with `ok` and a message) and reads one JSON answer per line on stdin
  (`{ id, value }`). Closing stdin or SIGTERM aborts (the `signal`). Answers are
  never echoed in events or logs. The TTY refusal stays for the terminal mode.
- **Panel**: a login-session manager spawns that command (same CLI, store and
  key the panel already passes to `check`/`login`), keeps the events in
  memory, and exposes, behind the session gate and CSRF:
  start, poll events after a cursor, answer, cancel. One session per module at
  a time, a hard timeout, the child killed on cancel/timeout/panel exit. The
  QR is rendered server-side to SVG and served from the panel origin
  (`img-src 'self'`).
- **Page**: a "Connect" button on modules that declare an interactive login;
  a step view that renders each event (text, yes/no, input — password type
  when secret, QR image) and posts answers; success reloads the row.
- **Fields set by the login**: the credential declaration gains an optional
  marker for fields the login produces; the panel shows them as set/unset
  without an input. Telegram marks `session`.
- **Key default**: when neither `PONTIX_SECRET_KEY` nor a key file is given,
  the CLI uses `~/.config/pontix.key` if it exists (the location the READMEs
  already document), so `pontix login` works from a plain terminal.

## Scope

- In: core field marker; CLI `--io=json` and the key default; panel session
  manager, routes, QR SVG, page flow, i18n (en/es); Telegram marks `session`
  and a test pinning the device identity on both clients; docs; tests.
- Out: OAuth/browser logins (unchanged); multi-account UI beyond what the
  existing account selector passes; any write tool for Telegram.

## Constraints

- Secrets typed in the page go only to the child's stdin; never logged, never
  returned in an event, never persisted outside the store.
- Existing panel routes, CSP, and auth behaviour unchanged.
- Adapters still import only `@pontix/core/adapter`.

## Tasks

- [x] T1 core + cli + telegram: field marker in the credential contract and in
  `inspect`/module listing; `interactiveLogin` presence exposed to the panel;
  `pontix login --io=json`; default key file; Telegram marks `session`;
  device-identity test. Tests.
- [x] T2 panel server: login-session manager, routes (start, events, answer,
  cancel, QR SVG), limits and cleanup. Tests.
- [x] T3 panel page: Connect button, step view, hidden input for login-set
  fields, i18n; docs (panel README, adapter guide, telegram README). Tests.
- [x] T4 live check: the owner connects Telegram from the panel.

## Acceptance criteria

- `pnpm -r build`, `pnpm -r typecheck`, `pnpm -r test` pass.
- From the panel alone: Connect → notice accepted → api_id/api_hash (when not
  stored) → QR → 2FA → row ready; `pontix check telegram` ok afterwards.
- Cancelling or timing out kills the child and stores nothing.
- No answer value appears in panel responses, events, or logs.
- `pontix login telegram` works from a terminal without exporting the key.

## Checks

- TDD: not configured; ordinary functional checks. Runner: vitest via
  `pnpm --filter <pkg> test`.
- Delivery: forecast ~900 authored lines; chain strategy
  `feature-branch-chain` (cached), branch `feat/panel-interactive-login` from
  `feat/telegram-adapter` (`3c45177`). Slices per task.
- Review: RDD on (global). First base: `3c45177`.

## Progress

- 2026-11-25: created. Mapped: no default key path exists in
  `resolveSecretKey` (`packages/core/src/secrets.ts`); READMEs document
  `~/.config/pontix.key`.
- 2026-11-25: T1 implemented in `0511df5` (route: delegated direct, one
  writer; writer trigger: core, cli, panel parsing, telegram, docs). Marker
  `setBy: "login"`; inspect exposes it and `interactiveLogin: true`;
  `pontix login <id> --io=json` (events say/ask/confirm/qr/done, answers
  `{id,value}`, confirm boolean, exit 0/130/1); default key
  `~/.config/pontix.key`; telegram `session` marked; `device.test.ts`.
  Checks: build, typecheck ok; core 311, panel 314, telegram 83 pass; cli
  260/261 — `e2e-hub` "every installed module" also fails on `3c45177` in a
  clean worktree (environmental, pre-existing). Native review of
  `3c45177..0511df5`: high, consent granted, four lenses, approved and
  acknowledged with warnings (JSON-mode rewiring ends on first line;
  non-boolean confirm hangs; default key can hard-fail; SIGTERM path
  untested) — follow-up fix delegated to the same writer.
- 2026-11-25: review follow-ups in `9dc4946` (JSON mode ends from the
  outcome with one `done`; any non-`true` confirm is no; an unusable default
  key is skipped with a warning, named key files stay strict; SIGTERM forces
  exit 130 after a 3 s grace; `LoginFrontEnd` rename; listener cleanup) and
  `00a2389` (e2e-hub hermetic: HOME pointed at a scratch path). Checks: build,
  typecheck ok; core 314, cli 265 (parent re-ran: pass), panel 314,
  telegram 83. T1 closed.
- 2026-11-25: T2 + T3 done (route: delegated direct, one writer; writer
  trigger: panel server module, routes, page, i18n, docs). `24077ef`
  (login-session manager + routes: start, events after cursor, QR SVG,
  answer, cancel; limits 10 min session, 2 min retention, 200 events, 64 KB
  line, 16 sessions; synthesized done on unexpected exit; `qr@0.7.2`) and
  `b25d77e` (Connect button, step view, safe links in notices, "Set by
  Connect" for `setBy: "login"` fields, en/es, docs). Checks: build,
  typecheck ok; panel 340 (parent re-ran: pass), cli 265; smoke on a scratch
  panel with a fake CLI ok (401/403/409 refusals, QR 200 svg no-store, secret
  never in logs). Page untested in a real browser until T4.
- 2026-11-25: native review of `0511df5..acc44bb`: high, consent granted,
  four lenses, approved and acknowledged with warnings: a refused answer
  leaves the question dead; giving up polling orphans the server session;
  children reaped only on 'exit' (not SIGTERM/SIGINT); any redraw cancels a
  running login (raised to must-fix: the page redraws on its own after the
  npm update check). Follow-up delegated to the same writer, with the
  suggestions (bind session to the panel cookie, end on dropped questions,
  byte-accurate line cap, named limits, step-view tests).
- 2026-11-25: follow-ups `fdd5cda`, `d771650`, `bc462c0` (session bound to
  the panel cookie; reap on SIGINT/SIGTERM; runs survive redraws in a DOM-free
  `login-run.ts`; refused answers re-sendable; give-up cancels; 409 resumes
  the same panel session's login; dropped questions end the session). Native
  review of `90fa4c9..bc462c0`: medium (slice budget), consent granted, one
  lens, approved and acknowledged with two warnings, fixed in `9324470`
  (re-raise only when no other listener; non-vacuous SIGTERM test proved red
  without the handler; stale polls ignored). `bc462c0..9324470`: medium,
  under budget, pending. Checks: build, typecheck ok; panel 365 (parent
  re-ran 363 before the last fix), cli 265. Panel restarted on 7801 with the
  new build for T4.
- 2026-11-25: T4 first browser run by the owner found three issues: the
  notice came out in English on a Spanish page, Cancel left the step view
  open, and each QR refresh added a second image. Fixed in `c11ecca`
  (`LoginIO.locale`, `pontix login --lang`), `6880b4f` (Telegram login in
  Spanish, neutral tú, terms quotes kept verbatim), `dd845e0`, `8c80c3d`
  (panel passes the page locale, one QR replaced in place, cancel closes,
  failed login dismissable). Native review of `cc63dd6..8c80c3d`: high,
  consent granted, four lenses, approved and acknowledged with warnings,
  fixed in `1291ab4` (terminal confirm accepts s/sí with `[s/N]`; missing
  locale reads as English; `--lang=es`) and `4d2ac53` (note lookup by
  module and account; one cancelled rule). `8c80c3d..4d2ac53`: medium,
  under budget, pending. Checks: core 314, cli 274, panel 375, telegram 90.
  Panel restarted with the locale/QR/cancel build; the last two fix commits
  are not yet loaded in the running panel.
- 2026-11-25: T4 done. The owner connected Telegram from the panel alone:
  Spanish notice, accept, QR scanned, 2FA prompted and accepted, row shows
  "sesión iniciada". `pontix check telegram` from a plain terminal (no key
  exported, default key file): ok. Native review of `8c80c3d..4d2ac53`:
  medium, consent granted, one lens, approved and acknowledged; advisory:
  no test drives the multi-account `closeView` lookup; `sí` with a combining
  accent is not normalized.
- Follow-ups noticed in the live run (not done): the credential table shows
  no field description, so the my.telegram.org link in the api_id/api_hash
  descriptions is invisible until the login asks for them; the "field names
  unconfirmed / run pontix capture" banner is noise for an official-API
  connector with no mappers; stored values show only as "defined", which
  read as "not set" to the owner.
- 2026-11-25: follow-up (route: direct inline, small): the owner found the
  panel asked for `api_id`/`api_hash` twice (table boxes and Connect). `f340f3a`
  on `feat/connect-owns-login-fields`: Telegram marks `apiId`/`apiHash`
  `setBy: "login"`; an account whose fields are all login-set has no Save and a
  primary Connect. Checks: build, typecheck ok; panel 377, cli 274,
  telegram 90, core 314. Assessment `main..f340f3a`: medium, under budget,
  pending. Owner re-testing from an empty store (Telegram fields forgotten;
  backup `~/.config/pontix/secrets.json.bak-telegram`).

## Next step

Owner decides: merge `feat/panel-interactive-login` (and
`feat/telegram-adapter` under it) to `main`, push, and which follow-ups to
take next.
