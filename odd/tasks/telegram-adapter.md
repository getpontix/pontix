# Telegram adapter

## Objective

A read-only Telegram connector for the operator's own user account (MTProto
user API, not a bot): list chats, read a chat's messages, search messages.
Installable by anyone, with explicit personal-use terms accepted at login.

## Problem and why

Step 3 of the Telegram plan. Steps 1 (credential write-back) and 2 (exclusive
sessions, shared `serve --http`) are merged to `main` (`00028b8`). The owner
wants their chats and groups reachable from Claude Code sessions.

Telegram's terms forbid using platform data for AI deployment without the
consent of every user in a chat; a notice does not make it compliant, it makes
the operator aware and accepting of the risk (likely consequence: the
`api_id` revoked). Owner decided with that knowledge (Engram
`pontix/telegram-connector-decision`).

## Design

- **Library**: `@mtcute/node`, pinned exactly (`0.32.8`), `MemoryStorage` only
  (never the sqlite default), `disableUpdates: true` for the serving client.
  Wrapped behind a small port (`TelegramPort`) returning plain DTOs; only the
  port implementation touches mtcute types.
- **Dependency exception**: the adapter contract test allows only
  `@pontix/core`; add a per-adapter exception map (`telegram` →
  `@mtcute/node`) with the reason, instead of widening the list for everyone.
- **Credentials**: `apiId` (`TELEGRAM_API_ID`), `apiHash`
  (`TELEGRAM_API_HASH`, secret), `session` (`TELEGRAM_SESSION`, secret, the
  mtcute session string). Each operator uses their own `api_id`.
- **Session**: `exclusiveSession: true`; `createSession` imports the string,
  healthcheck is `getMe`; `close()` destroys the client and re-persists the
  session string only if it changed (`persistCredential`).
- **Errors**: `AUTH_KEY_UNREGISTERED`, `SESSION_REVOKED`,
  `AUTH_KEY_DUPLICATED`, `USER_DEACTIVATED*` → auth failure naming
  `pontix login telegram`; `FLOOD_WAIT_n` → rate limited with the wait.
- **Interactive login (generic)**: optional `Adapter.interactiveLogin(io)` in
  core; `pontix login <module>` runs it when present (terminal prompts, hidden
  secret input, QR rendering), then stores the returned declared fields.
  Telegram's login shows the risk notice and requires explicit acceptance,
  asks for `api_id`/`api_hash` if missing, signs in by QR (2FA password
  prompted) on a separate client with updates on, exports the session.
- **Tools** (all `readOnly: true`; third-party ones declare `thirdPartyData`):
  `get_me`, `list_chats`, `read_messages`, `search_messages`. Bounded limits,
  long texts truncated. Never marks messages read.
- **Category**: add `messaging` to `AdapterCategory`.

## Scope

- In: core contract additions, CLI interactive login, dependency exception,
  the adapter with tests on a fake port, README with terms, docs.
- Out: sending messages or any write, media download, live updates, a catalog
  entry, the panel UI for this login.

## Constraints

- Adapters import only `@pontix/core/adapter`; no other exception than mtcute.
- Existing adapters and tests unchanged in behaviour.
- No fabricated quotes of Telegram's terms: quote only text fetched from the
  source, otherwise summarize and link.

## Tasks

- [x] T1 core + cli: `messaging` category; `interactiveLogin` contract and
  `LoginIO`; `pontix login` runs it and stores the declared fields; per-adapter
  dependency exception in the contract test. Tests.
- [x] T2 adapters/telegram: package (mtcute pinned), port + mtcute
  implementation, DTO mapping, session, error mapping, four tools, interactive
  login with risk notice and QR. Tests on a fake port.
- [x] T3 docs (adapter README, connectors, root list done; the adapter-guide section on interactive login was done in T1): adapter README (personal use, own risk, no warranty, terms
  links), `docs/connectors.md`, root README list, adapter guide section on
  interactive login and library exceptions.
- [x] T4 live check with the owner's account (needs `api_id`/`api_hash` from
  my.telegram.org): `pontix login telegram`, `pontix check telegram`, the
  shared server serving the tools.

## Acceptance criteria

- `pnpm -r build`, `pnpm -r typecheck`, `pnpm -r test` pass.
- `pontix inspect telegram` lists four read-only tools, three gated by
  third-party data.
- Login refuses to continue without explicit acceptance of the notice.
- Nothing is written to disk by mtcute; the session lives only in the store.

## Checks

- TDD: not configured; ordinary functional checks. Runner: vitest via
  `pnpm --filter <pkg> test`.
- Delivery: forecast ~1200 authored lines; cached chain strategy
  `feature-branch-chain`, branch `feat/telegram-adapter` from `main`
  (`00028b8`). Slices per task.
- Review: RDD on (global). Base for the first slice: `00028b8`.

## Progress

- 2026-11-24: mapped the adapter contract (no interactive login hook, deps
  limited to core, no messaging category, no `http` on the context) and
  researched mtcute 0.32.8 (QR login needs updates on; session string holds
  only the primary DC auth key; flood wait auto-slept up to 10 s).
- 2026-11-24: T1 done. Route: delegated direct, one writer (writer trigger:
  core adapter.ts, cli login.ts/login-io.ts/adapter-contract.ts, docs, tests).
  Commits `9d76525` (feat(core): messaging category, `LoginIO`,
  `Adapter.interactiveLogin`; panel category labels) and `6a16c53` (feat(cli):
  interactive `pontix login`, `login-io.ts`, `qr@0.7.2` pinned in cli,
  `ADAPTER_DEPENDENCY_EXCEPTIONS`, adapter-guide). Checks: `pnpm -r build` ok,
  `pnpm -r typecheck` ok, core 309, cli 238, mcp-runtime 181, panel 313 tests
  pass. Decisions: confirm accepts `y`/`yes`; Ctrl-C exits 130; interactive
  login wins over `oauth` when both are declared; exception applies to
  `dependencies` or `peerDependencies`.
- 2026-11-24: T2 + T3 done. Route: delegated direct, one writer (writer
  trigger: new adapter package + cli fixes + docs). Commits `c26e3b6`
  (fix(cli): validate the login return, report store read errors, all-or-nothing
  write with rollback, `Object.hasOwn` for the exception map), `683890d`
  (feat(telegram): port, single mtcute file, errors, session, four tools, QR
  login, 75 tests), `d3ea9bd` (docs(telegram): README, connectors, root list).
  Checks: `pnpm install` ok (better-sqlite3's install script ran via
  prebuild-install, no prompt; not needed by us, MemoryStorage only),
  `pnpm -r build` ok, `pnpm -r typecheck` ok, telegram 75 tests pass, cli 249
  pass, `pontix inspect telegram` lists 4 read-only tools, 3 with
  `thirdPartyData`. Decisions: env vars are `PONTIX_TELEGRAM_*` (repo
  convention) instead of `TELEGRAM_*`; no `mappers.json` (no contract demands
  it; `files` is `dist` only); version 0.1.0; service messages are skipped in
  reads. Gaps: the mtcute implementation (`mtcute.ts`) has no automated test
  (needs network), only a load smoke; `since`/`beforeId` paging and the QR flow
  are unverified until T4; the notice quotes two short fragments of the terms
  (sections 1.5 and 4.2) as returned by a page fetch, to be re-checked
  by the owner against the live page; the limiter is acquired once per tool call.

- 2026-11-24: native review of `e39d299..ed1659b`: risk medium, consent
  granted, one lens, approved and acknowledged. Its two warnings fixed inline
  in `9029b22`: mtcute normalizes `FLOOD_WAIT_42` to `FLOOD_WAIT_%d` with the
  number in `.seconds` (probed on the real class), so the flood wait mapped to
  upstream error; and a login whose `apiId`/`apiHash` came from the
  environment was refused after the QR sign-in. Now a field the environment
  supplies with the same value is left there and the rest is stored. New test
  on the real mtcute error class. Checks: telegram 79, cli 250, typecheck ok.
  Assessment of `ed1659b..9029b22`: medium, under budget (82), pending.
  Terms quotes in the login notice (§1.5, §4.2) re-checked verbatim against
  core.telegram.org/api/terms by an independent fetch.
- 2026-11-24: native review of `ed1659b..9029b22`+doc: medium, consent
  granted, one lens, approved and acknowledged. Follow-ups: only `*_WAIT_%d`
  errors carry seconds (probed: `*_MIGRATE_%d` carries `newDc`, not
  `seconds`); tests that a plain error and a migration have no wait; the
  all-kept login says "Stored nothing new". Checks: telegram 80, cli 251.

- 2026-11-25: T4 in progress. Terminal login worked (needs
  `PONTIX_SECRET_KEY_FILE=~/.config/pontix.key`; apiId/apiHash entered in the
  panel were reused). `pontix check telegram`: ok. The session showed as
  "mtcute on nodejs" in Telegram's device list; `7cdce3c` names it Pontix via
  `initConnectionOptions` on both clients (typecheck, build, 80 tests ok).
  Assessment of `cb70d66..7cdce3c`: medium, under budget, pending in the slice.
  Follow-ups asked by the owner: interactive login from the panel (notice,
  api_id/api_hash with a link to my.telegram.org, QR in the page, 2FA field);
  the panel shows an input for `PONTIX_TELEGRAM_SESSION`, which only the login
  can produce; the terminal login does not find the store key by default.

- 2026-11-25: T4 done. Telegram's device list shows the session as Pontix.
  Shared server restarted (`telegram` module ready, 4 tools). This session had
  a stdio server from before the HTTP switch; one `/mcp` reconnect. Live
  calls: `get_me`, `list_chats` (5), `read_messages` (3) all ok, nothing
  marked as read.
- 2026-11-25: native review of `cb70d66..9636cba`: medium, consent granted,
  one lens (reliability), approved and acknowledged. Advisory: no test pins
  the device identity on both clients (a stubbed-import test would).

## Next step

Interactive login from the panel (notice, api_id/api_hash with a link to
my.telegram.org, QR in the page, 2FA field); hide the input for the session
field; let the terminal login find the store key by default.
