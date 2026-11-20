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
- [ ] T2 mcp-runtime: one runtime per (module, account), shared limiter,
  injected and stripped `account` argument, per-account cache, call-time write
  gating for `module:account`, extra env captured and scrubbed, reload picks up
  new accounts, status per account. Tests.
- [ ] T3 cli: `--allow-writes` accepts `module:account` (usage and errors),
  `--account` on `login`, `check`, `capture`. Tests.
- [ ] T4 panel: accounts per module in the API and UI, add account, name the
  primary account,
  per-account credentials/check/sign-in/OAuth callback, i18n (en, es). Tests.
- [ ] T5 docs (READMEs, adapter guide, architecture) and live check: two
  Wallapop accounts served at once, each answering with its own profile.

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

## Next step

T2.
