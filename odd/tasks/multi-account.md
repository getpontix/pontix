# Multi-account

## Objective

Let one connector serve several named accounts of the same service (two
Wallapop accounts, a personal and a work calendar, a secondary X account) from
one Pontix server, without touching any adapter.

## Problem and why

Everything keys on the module id today: the credential store holds
`(module, field)`, environment variables are fixed per module
(`PONTIX_WALLAPOP_REFRESH_TOKEN`), one session is created per module and the id
is the tool prefix. A second account of the same service is impossible. Pontix
exists to cross data between services; several accounts per service is part of
that, and it lets a risky connector (a private-API X adapter) run on a
secondary account.

## Design (decided 2026-11-20)

- **Account names**: `^[a-z][a-z0-9]{0,23}$` (no `-` or `_`, so env names stay
  unambiguous). Accounts are named after whose they are (`duin: personal,
  maria`). The **primary** account is the one stored and configured as today
  (unsuffixed store key and env names); its name is chosen by the user and
  kept in `accounts.json` beside `panel.json` (`{"duin":{"primary":"personal"}}`),
  `default` until one is chosen. Renaming it changes no secret. The primary
  account is the one used when a call names none.
- **Tools**: same tool set per module; every tool gains an optional `account`
  string argument, injected by the runtime and stripped before the adapter sees
  the input. Omitted means the primary account. An unknown account is a clear error naming
  the known ones. Tool names do not change.
- **Store**: the primary account keeps `secrets[module][field]` and its AAD
  `module:field`, so existing files read unchanged (no migration). Another
  account is stored under the key `module@account`, AAD `module@account:field`,
  so ciphertext cannot move between accounts.
- **Environment**: the primary account reads `field.env`; account `work` reads
  `field.env + "__WORK"` (e.g. `PONTIX_WALLAPOP_REFRESH_TOKEN__WORK`). Declared
  env names never contain `__`.
- **Discovery**: a module's accounts are the primary one plus every `module@account`
  in the store plus every account suffix found on its declared env names.
- **Sessions**: one `ModuleRuntime` per (module, account), each with its own
  session and result cache. The rate limiter stays **shared per module** (same
  upstream, usually the same IP).
- **Writes**: `--allow-writes=wallapop` grants every account;
  `--allow-writes=wallapop:work` grants only that account, enforced at call
  time. A write tool registers when any grant matches its module.
- **Adapters**: untouched. `AdapterContext` gains nothing an adapter must read.
- **Panel**: accounts per module, "add account", and per-account credentials,
  check and sign-in. Accounts live in the store and environment, not in
  `panel.json`, and not in `pontix inspect` (adapter contract unchanged).
- **CLI**: `login`, `check` and `capture` take `--account <name>`.

## Scope

- In: core store and resolution, runtime routing, CLI flags, panel, docs, a live
  check with two accounts of one connector.
- Out: per-account enable/disable in the panel (an account with credentials is
  served), per-account rate limits, migrating env files, the X adapter.

## Constraints

- Existing setups (store files, env files, MCP configs, tool names) keep working
  byte for byte with no action.
- Adapter contract and `pontix inspect` output unchanged.
- No new dependencies. Secrets never logged; env values scrubbed at startup like
  the declared ones.

## Tasks

- [x] T1 core: account names, primary-account name file (`accounts.json`), store keyed by `module@account` with its AAD,
  `resolveCredentials(..., account)` with the `__ACCOUNT` env suffix, account
  discovery helper, OAuth pending state carrying the account. Tests.
- [x] T2 mcp-runtime: one runtime per (module, account), shared limiter,
  injected and stripped `account` argument, per-account cache, call-time write
  gating for `module:account`, extra env captured and scrubbed, reload picks up
  new accounts, status per account. Tests.
- [x] T3 cli: `--allow-writes` accepts `module:account` (usage and errors),
  `--account` on `login`, `check`, `capture`. Tests.
- [x] T4 panel: accounts per module in the API and UI, add account, name the
  primary account,
  per-account credentials/check/sign-in/OAuth callback, i18n (en, es). Tests.
- [x] T5 docs (READMEs, adapter guide, architecture) and live check: two
  Wallapop accounts served at once, each answering with its own profile.
  Docs done (`63d3b10`); live check done with the owner's DUIN login copied
  as a second account (see Progress); two different people still to confirm.

## Acceptance

- An existing single-account setup behaves exactly as before.
- Two accounts of one module answer with their own data through the same tool.
- `--allow-writes=module:account` lets that account write and refuses the other.
- The panel adds an account, stores its credentials and checks it.
- `pnpm -r test`, `pnpm -r typecheck`, `pnpm -r build` pass.

## Checks

- TDD: not configured for this project (no project or session setting);
  ordinary functional checks. Runner: vitest via `pnpm --filter <pkg> test`.
- Per task: the touched packages' tests, `pnpm -r typecheck`, `pnpm -r build`.
- Delivery: forecast ~2,000 authored lines across five tasks, over the ~400
  line budget; delivery strategy ask-on-risk, chain strategy
  `feature-branch-chain` (user, 2026-11-20): tasks accumulate on
  `feat/multi-account`, one merge to `main` at the end.

## Progress

- 2026-11-20: mapped core, runtime, cli and panel (delegated read-only map).
  Branch `feat/multi-account` from `main` (`e84f68b`).

- 2026-11-20: user: accounts are named per person (`duin personal`, `duin
  maria`), including today's one -> primary account with a chosen name.
  Delivery: feature branch, merged once at the end.

- 2026-11-20: T1 done in `f0dfe8b` (`feat(core): named accounts in the credential
  store and resolution`). Route: delegated direct, one writer (writer trigger:
  several non-trivial core files). 13 files in `packages/core`, +612/-29 lines
  (about 285 of them tests, 19 README). New `accounts.ts`; `secrets.ts`,
  `credentials.ts`, `oauth.ts`, `auth.ts` extended; `index.ts` exports accounts.
  Nothing added to `@pontix/core/adapter` (two new host-only names pinned in
  its test). Evidence: `pnpm --filter @pontix/core test` 279 passed;
  `pnpm -r typecheck`, `pnpm -r build` clean; `pnpm -r test` all packages green
  (core 279, mercadona 32, gcal 133, duin 167, wallapop 122, mcp-runtime 76,
  panel 265, cli 184). Old-format store file read back by a hand-built fixture.
  Design calls: `SecretStore.forget(module, field?, account?)` without an
  account forgets the primary only; `modules()` returns base module names, not
  `module@account` keys; `AuthSession` takes `options.account` (message only);
  RDD review: not run (no consent handled by this writer; assessment left to
  the parent).

- 2026-11-20: T2 done. Route: delegated direct, one writer (writer trigger:
  runtime files plus core follow-ups). Commits: `a0cf7dc` and `90e6797`
  (`fix(core)`, T1 review findings, +96/-10 together) and `2799cf7`
  (`feat(mcp-runtime): serve several accounts of one module through an optional
  account argument`, +879/-106, about 350 of them tests; over the ~400
  heuristic because the runtime rewrite and its end-to-end tests are one
  behaviour: new `module-accounts.ts` ~190, `tools.ts` routing, options,
  startup, reload, README).
  T1 review findings fixed: `setPrimaryAccount(path, module, primary, others)`
  refuses a name another account already holds; account names are asserted on
  the read paths (`resolveCredentials`, `SecretStore.get/fieldsFor/forget`);
  `parseAccounts` builds a null-prototype object; second review: new
  `readAccountsStrict` (missing file is `{}`, unreadable or unparsable is an
  error) used by the writer so a rename cannot wipe other modules' names.
  Evidence: `pnpm --filter @pontix/core test` 287 passed;
  `pnpm --filter @pontix/mcp-runtime test` 96 passed (20 new in
  `accounts.test.ts`, existing 76 unchanged); `pnpm -r typecheck`, `pnpm -r
  build` clean; `pnpm -r test` all green (core 287, mercadona 32, gcal 133,
  duin 167, wallapop 122, mcp-runtime 96, panel 265, cli 184, template 1).
  Design calls: `ServeOptions.accountsPath` (omitted: every primary is
  `default`, nothing read from home; the CLI passes `defaultAccountsPath(home)`
  in T3). Runtimes keyed by slot, so renaming the primary re-labels without a
  new session. Every tool gets optional `account`; a tool whose input is not a
  plain object, or already has its own `account`, is registered unchanged, runs
  on the primary and says so in its description. Caches are per runtime, created
  on first use. Event `account` is omitted for the primary (old output
  identical). Grants `module:account` and `module_tool:account`, matched by
  account name at call time; registration needs any matching grant; refusal is
  `not_supported`. `unmatchedWriteGrants` flags unknown targets and invalid
  account parts, not nonexistent accounts (they can appear later). A module is
  `ready` when any account serves; a failed account is `unavailable` in
  `ModuleStatus.accounts` (additive) and calls to it error. Watcher polls the
  store and `accounts.json`; sync reloads, starts new and closes removed
  accounts. Tool descriptions list accounts as of registration (not refreshed
  per connected client). RDD review: not run (assessment left to the parent).

- 2026-11-20: T3 done. Route: delegated direct, one writer (writer trigger:
  runtime follow-ups plus several cli files). Commits: `758ca16`
  (`fix(mcp-runtime): close a removed account after its calls return, reconnect
  only changed accounts, share the env account rule with core`, +187/-27) and
  `82bdd72` (`feat(cli): pick an account with --account and limit writes with
  module:account`, +432/-27, about 280 of them tests).
  T2 review findings fixed in `758ca16`: a removed account's runtime is
  `retire()`d (closed only when its last lease returns; new calls get "Unknown
  account" at once), with a test holding a call in flight during removal; the
  hot add/remove/rename test polls for the expected state until a deadline
  instead of fixed sleeps; core exports `ACCOUNT_ENV_SEPARATOR` and
  `accountEnvSuffix`, used by discovery (narrowed to upper-case valid names) and
  by the runtime's capture and scrub (any suffix, so scrubbing is at least as
  broad as capture); `StartedModules.modules` is now a function (live view),
  callers and tests updated; a watcher tick re-logins only accounts whose own
  stored fields changed (per-account sha256 of declared field values, never
  logged), so renaming the primary or adding another account reconnects nothing
  else (test counts `createSession` per account).
  CLI: `serve` passes `accountsPath` (`--accounts-file`, then
  `PONTIX_ACCOUNTS_FILE`, then `defaultAccountsPath(home)`; there was no
  config-dir override before). `--allow-writes` validates each name with the
  runtime's now-exported `parseWriteGrant`. `--account` on `login`, `check`,
  `capture` resolves with `accountSlot(name, primaryAccount(...))`; a name equal
  to the primary is the primary, so its output is identical to today; other
  accounts add `account` to the check/capture report and to login's message.
  New `pontix accounts list <module>` and `pontix accounts primary <module>
  <name>` (trivial, so done here rather than in T4). Usage and
  `packages/cli/README.md` updated.
  Evidence: `pnpm --filter @pontix/mcp-runtime test` 98 passed, `pnpm --filter
  @pontix/cli test` 194 passed (new `e2e-accounts.test.ts` spawns the built CLI:
  two accounts served with their own data, check/login/accounts), `pnpm -r
  typecheck`, `pnpm -r build` clean, `pnpm -r test` all green (core 287,
  mercadona 32, gcal 133, duin 167, wallapop 122, mcp-runtime 98, panel 265,
  cli 194, template 1).
  Design calls: every declared field is per account (base URL and client id
  too), with no fallback to the primary's value, so a second account of a
  connector with a non-secret base URL field needs its own. A watcher reload
  that fails keeps the working session and is not retried until that account's
  fields change again. RDD review: not run (assessment left to the parent).

- 2026-11-20: T4 done. Route: delegated direct, one writer (writer trigger:
  runtime follow-ups plus many panel files). Commits: `8c7617b`
  (`fix(mcp-runtime): retry a failed credential reload, bind write grants to
  account slots, surface primary-name clashes and report a module with no
  serving account as unavailable`, +297/-21 incl. tests) and the
  `feat(panel): manage several accounts per connector, ...` commit (+1353/-95,
  about 750 of them tests; over the ~400 heuristic because the API, the UI and
  their tests are one behaviour: `accounts.test.ts` 26 tests, views, api and
  modules tests, plus `server.ts` routes, `main.ts` handlers, `i18n.ts`).
  T3 review and branch-review findings fixed in `8c7617b`: the per-account
  digest is recorded only after a successful reload, and the watcher retries a
  failed reload with growing gaps (4s doubling, capped at 5 min, reset when a
  file changes) without waiting for the files to change, so a transient failure
  after a rotation is not lost (`ModuleAccounts.sync` returns whether a retry is
  due); `parseWriteGrant` is the single rule (an empty target `:work` is now
  refused there, the CLI no longer re-checks colons); `pontix accounts` compares
  with the primary's name instead of `index === 0` (contract also documented on
  `discoverAccounts`); `capture --account` test added; write grants are bound to
  the slot the name meant at server start (`boundPrimary`), so renaming the
  primary live never moves a grant to a different session; core
  `accountConflicts` and a logged warning plus `ModuleStatus.conflicts` surface
  a store or env account carrying the primary's name (it is still not served);
  the live status getter derives `ready`/`unavailable` from whether any account
  serves.
  API shape: `GET /api/modules` modules carry `accounts: [{name, primary,
  credentials[...]}]` (primary first; top-level `credentials` stays the
  primary's). The account travels as an optional JSON body field `account` on
  `POST .../credentials`, `/check`, `/login` and `/oauth/start` (a body-less
  request or the primary's own name means the primary). New routes:
  `POST .../accounts {name}` (validates: 400 `bad_account_name`, 409
  `account_exists` or `account_is_primary`; stores nothing),
  `POST .../accounts/remove {account}` (forgets every field; 400 for the
  primary, 404 unknown), `POST .../accounts/primary {name}` (calls
  `setPrimaryAccount`, 409 with its message when taken). `loginsInFlight` is
  keyed `module@slot`; OAuth pending carries the slot, so the callback stores
  the refresh token under the account the sign-in began for even if the primary
  is renamed meanwhile, and reads the client id and secret from that account.
  Spawned CLI: no `--account` for the primary, `--account <name>` otherwise,
  `--accounts-file` when `sources.accountsFile` differs from
  `PONTIX_ACCOUNTS_FILE` or `defaultAccountsPath(home)`.
  UI: each module shows one section per account (name, primary badge, its rows,
  Save / Test / Sign in scoped by `data-account`), Rename on the primary, Remove
  on the others, and an Add account box. An added name is a client-side draft
  form until a credential is stored (an account exists once one is), then it is
  an ordinary account. Single-account display is one primary section.
  Design calls: renaming the primary only writes `accounts.json`, but it needs
  the credential store and the same front door as every credential write
  (501 `no_credential_store` otherwise), so there is one rule; the panel reads
  accounts the way the CLI discovers them (store plus declared env names present
  in the env file); every declared field is per account, including the OAuth
  client id.
  Evidence: `pnpm --filter @pontix/panel test` 307 passed, `@pontix/cli` 196,
  `@pontix/mcp-runtime` 104, `@pontix/core` 289; `pnpm -r typecheck` and
  `pnpm -r build` clean; `pnpm -r test` all green (core 289, mercadona 32,
  gcal 133, duin 167, wallapop 122, mcp-runtime 104, panel 307, cli 196,
  template 1). Not exercised: a real browser (the DOM handlers in `main.ts`
  have no test harness; views and API are tested), and no live service (T5).
  RDD review: not run (assessment left to the parent).

- 2026-11-20: T5 docs part done. Route: delegated direct, one writer. Commits:
  `af2a416` (`fix(panel,mcp-runtime): refuse removing an env-only account; stop
  retrying refused credentials and cap automatic retries`) and `63d3b10`
  (`docs: explain several accounts per connector for users and contributors`).
  T4 review follow-ups in `af2a416`: (1) panel `accounts/remove` on an account
  whose fields all come from suffixed env variables answers 409
  `account_in_environment` with a message naming the variables to delete from the
  env file (nothing forgotten); an account with both store and env fields forgets
  the store part and answers 200 with a `message` saying which variables remain;
  the UI toasts `message` when present (`AccountAnswer` carries it). An account
  counts as env-sourced per field by `set && !storedHere`, so a field present in
  both sources is reported as stored. (2) `ModuleRuntime.reload` returns
  `retryable`, from `isTransient(error)`: non-`PontixError` (network/socket),
  `rate_limited`, `outcome_unknown`, and `upstream_unavailable` without a 4xx
  status (or 408/429) retry; `auth_required`, `auth_failed`, `invalid_input`,
  `not_supported`, `upstream_changed` and other 4xx do not. A refused account's
  digest is remembered (`#refused`), so no other file change logs it in again
  until its own stored fields change, and its status problem ends with "not
  retried until this account's credentials change". The watcher stops after 8
  consecutive failed retry rounds (gaps 4s doubling to 5 min, about 13 min) and
  waits for a file change; a warning is logged once. Docs: root README (new
  section, write-grant rule), panel README (accounts section, retry notes),
  architecture (section and three decisions), adapter guide (section 3: nothing
  to do, every field per account, no module-level state, no `__` in env names),
  mcp-runtime README (retry and conflicts); cli README already matched the code.
  Adapter READMEs (wallapop, duin, mercadona, gcal): one line on the `__NAME`
  suffix; tables unchanged.
  Evidence: `pnpm --filter @pontix/panel test` 309 passed (2 new: env-only
  refusal, mixed store+env); `@pontix/mcp-runtime` 106 passed (2 new: refused
  password tried once while another account's file changes and 6s pass, then a
  changed password is taken up at once; `isTransient` table); `@pontix/cli` 196,
  `@pontix/core` 289; `pnpm -r typecheck`, `pnpm -r build` clean; `pnpm -r test`
  all green (core 289, mercadona 32, gcal 133, duin 167, wallapop 122,
  mcp-runtime 106, panel 309, cli 196, template 1). Not tested: the 8-try cap
  itself (it takes about 13 real minutes of backoff; the constant and branch are
  one line), a real browser, and no live service. RDD review: not run
  (assessment left to the parent).

- 2026-11-20: T5 live check (parent, inline; the owner has no second account,
  so the owner's DUIN login was copied as a second account `prueba` in an
  isolated sandbox: copied store, own accounts/panel/status files, panel on
  127.0.0.1:7803 with passphrase; the real store and config were not touched).
  Panel API: rename primary -> `personal` 200 (accounts.json written); add
  `prueba` 200; save its email/password 200, both listed as stored; duplicate
  name 409 `account_exists`; `Maria-1` 400 `bad_account_name`; rename primary
  onto `prueba` 409; check `personal` ok, check `prueba` ok; remove `prueba`
  200, only `personal` left. MCP over stdio (`pontix serve duin
  --allow-writes=duin:prueba`): 8 tools, `account` described with "personal,
  prueba"; `duin_list_workouts` with no account, `personal` and `prueba` each
  returned 20 workouts; `maria` -> `invalid_input` naming the known accounts;
  write as `personal` refused `not_supported` naming the grant; write as
  `prueba` passed the gate and reached DUIN (bogus plan id, refused with
  nothing written); `pontix_status` shows both accounts ready; activity events
  carry `account: prueba` for the secondary. Not proven live: two different
  people seeing different data (covered by the T3 e2e test with distinct
  data); to confirm when a second real account exists.

## Next step

Merge `feat/multi-account` into `main` (user decision). Then: confirm with a
second real account when available; X adapter (private web API, secondary
account) is the next feature.
