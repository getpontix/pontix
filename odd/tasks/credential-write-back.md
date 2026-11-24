# Credential write-back

## Objective

An adapter can persist a credential that changed at runtime (a rotated refresh
token, a renewed session string) back into the encrypted store, through an
opaque method on its context, without ever holding the store.

## Problem and why

`AdapterContext` carries only `credentials`, `logger` and `limiter`
(`packages/core/src/adapter.ts:168`), so credentials are read-only for an
adapter. Wallapop already discards the rotated `refresh_token` for this reason
(`adapters/wallapop/src/auth.ts:80-98`). A Telegram user connector would renew
its session string the same way. This is step 1 of the Telegram plan and stands
on its own.

## Design

- **Store safety first**: `SecretStore.set` / `forget` write the in-memory
  snapshot loaded at `open()`, with no lock and no re-read
  (`packages/core/src/secrets.ts:~134`, `#write` `:~215`). The server, the
  panel and the CLI each hold a long-lived instance, so a write can drop
  another process's newer write. Writes become read-modify-write under a lock
  file: lock, re-read the file, apply the one change, atomic write, unlock.
  This fixes lost updates for every writer, not only write-back.
- **Context method**: `AdapterContext.persistCredential(field, value)`, async.
  Built in `ModuleRuntime.#connect` (`packages/mcp-runtime/src/runtime.ts:109`),
  closed over the module id and the account, with a write-capable store
  injected from `server.ts`. The adapter never receives the store; if adapters
  later run in their own process this becomes an IPC call with the same shape.
- **Rules**: only fields the adapter declared; refused (logged, not thrown)
  when the field's current value came from the environment, since writing it
  would silently shadow the env value; the value is redacted in logs.
- **No self-reload**: a write-back changes the store stamp and the account
  digest, which today makes `watchCredentials` re-login the account and clear
  its caches. The runtime records the new digest for that account when it
  writes, so the next sync sees no change.
- **Wallapop**: persist the rotated `refresh_token` when the exchange returns
  one different from the stored token.

## Scope

- In: store lock + re-read, `persistCredential` in core and runtime, Wallapop
  use, docs (adapter guide), tests.
- Out: credential provenance beyond the env check, per-account serialization of
  concurrent refreshes inside an adapter (adapter concern, noted in the guide),
  process-per-adapter isolation, Telegram itself.

## Constraints

- `SecretStore`, `resolveCredentials` and `CredentialSource` stay out of
  `@pontix/core/adapter`; `packages/cli/src/adapter-contract.ts` keeps passing.
- Adapters still depend only on `@pontix/core`.
- Existing reload, account drain and gating behaviour unchanged.

## Tasks

- [x] T1 core: `SecretStore` writes are lock + re-read + atomic write; a
  concurrent write from a second instance is not lost (test with two
  instances); stale lock handling.
- [x] T2 core + mcp-runtime: `AdapterContext.persistCredential`; declared
  fields only; env-sourced refused with a log; no self-triggered reload; tests.
- [x] T1b core (review follow-ups on the lock): `breakStale` restore via
  `linkSync` swallows failures (hard links unsupported, or path retaken) and
  can destroy a live lock; empty/unparsable lock behaviour untested.
- [x] T3 wallapop: persist the rotated refresh token; tests.
- [x] T4 docs: adapter guide section on `persistCredential` and its rules.

## Acceptance criteria

- Two `SecretStore` instances writing different fields both survive.
- An adapter calling `persistCredential` sees the value in the store; the
  running account is not re-logged in because of its own write.
- Undeclared or env-sourced fields are not written.
- `pnpm -r build`, `pnpm -r typecheck`, `pnpm -r test` pass.

## Checks

- TDD: not configured for this project (no project or session setting);
  ordinary functional checks. Runner: vitest via `pnpm --filter <pkg> test`.
- Per task: touched packages' tests, `pnpm -r typecheck`, `pnpm -r build`.
- Delivery: forecast ~450 authored lines across four tasks, just over the ~400
  line budget; ask-on-risk with the project's cached chain strategy
  (`feature-branch-chain`, user, 2026-11-20): tasks accumulate on
  `feat/credential-write-back`, one merge to `main` at the end.
- Review: RDD on (global). Assess each work-unit commit against the last
  reviewed boundary (branch point `b139689`).

## Progress

- 2026-11-24: Telegram plan agreed (user wants to read personal chats and
  groups; option 1, user API). Telegram terms read: content-licensing page
  forbids use of platform data for AI deployment without every user's consent;
  Telegram decision deferred to step 3. Step 1 authorized. Mapped store,
  resolution, context, reload and writers (delegated read-only map). Branch
  `feat/credential-write-back` from `main` (`b139689`).

- 2026-11-24: T1 done. Route: delegated direct, one writer (writer trigger:
  `secrets.ts` + `secrets.test.ts`, non-trivial). Commit `3fae233`: sync lock
  file `<secrets>.lock` (`openSync wx`, `Atomics.wait` 15 ms steps, 5 s
  timeout), stale after dead pid or 30 s, re-read under lock, salt adoption
  when two instances created the file; `set`/`forget` signatures unchanged.
  Checks (writer): core 299, cli 206, panel 313; `pnpm -r typecheck`,
  `pnpm -r build` pass. Parent spot check: core 299/299.
- 2026-11-24: native review of `b139689..1bef58e`: risk medium (slice budget
  reached, 402 lines), consent granted, one lens (reliability), approved and
  acknowledged. Advisory findings fixed in `a9cf505`: owner token `pid:nonce`,
  release only by the owner, stale lock broken once via rename-aside and
  verified/restored, orphan empty lock unlinked on write failure, comment that
  `Atomics.wait` blocks the thread up to the timeout. Checks (writer): core
  302, cli 206, panel 313, typecheck and build pass. Parent spot check: core
  302/302. Assessment of `1bef58e..a9cf505`: medium, under budget (160 lines),
  pending in the next slice.

- 2026-11-24: native review of `b139689..0c6adb6` (whole branch so far, asked
  by the stop hook): risk medium, reliability lens, approved and acknowledged.
  Advisory: lock restore via `linkSync` swallows failures; empty-lock path
  untested -> T1b.
- 2026-11-24: T2 done. Route: delegated direct, one writer (writer trigger:
  core `adapter.ts`, mcp-runtime `runtime.ts`/`module-accounts.ts`/
  `credentials.ts`/`startup.ts`/new `persist.ts`, cli `check.ts`/`capture.ts`,
  10 test helpers). Commit `6f0c433`. Native review of `0c6adb6..6f0c433`:
  risk high, consent granted, four lenses, approved and acknowledged, with
  warnings fixed in `76b27b8`: write tracking per connection (an outgoing
  session's write makes the next sync reload the new one), retired or removed
  sessions refused, `writer.set` failure logged not thrown, full contract in
  the `AdapterContext` TSDoc, env provenance from the module's env copy, shared
  `assertPersistable` for runtime and cli stubs. Checks (writer): core 302,
  mcp-runtime 137, cli 206, `pnpm -r typecheck`/`build`/`test` pass. Parent
  spot check: mcp-runtime 137/137. Assessment of `6f0c433..76b27b8`: medium,
  under budget (343 lines), pending in the next slice.
- Note for T3 (resolved in `a058507`): `pontix check` and `capture` used a
  warn-only stub, so a Wallapop check that rotated the refresh token would have
  discarded it.
- 2026-11-24: T1b and T3 done. Route: delegated direct, one writer (writer
  trigger: core `secrets.ts`, wallapop `auth.ts`/`mappers.json`, cli
  `check.ts`/`capture.ts`/`index.ts`, mcp-runtime export of `persistFor`, plus
  tests). Commits: `eec41f8` lock restore never drops a live lock (link, then
  rename when the path is free, else keep the aside copy and throw), empty or
  unparsable lock stale after 2 s; `a058507` Wallapop keeps and persists the
  rotated refresh token, single-flight exchange per session, `pontix check`
  and `capture` persist through the store with the runtime's rules. Checks
  (writer): core 307, wallapop 127, cli 210, panel 313, mcp-runtime 137,
  `pnpm -r typecheck`/`build`/`test` pass. Parent spot check: wallapop
  127/127.
- 2026-11-24: native review of `6f0c433..a058507` (844 lines): risk high,
  consent granted, four lenses, approved and acknowledged. Follow-ups sent to
  the writer: wallapop must not swallow contract errors from write-back;
  document and test that the auth flow is per session (it is: created in
  `session.ts:36`); orphaned `ModuleRuntime` doc comment; mock reset in lock
  tests; capture write-back test; comment that store writes are synchronous
  and bounded by the lock timeout. Not taken: sharing env provenance with
  `resolveCredentials` (duplication noted).

- 2026-11-24: review follow-ups in `df8db55` (writer; it also carried this
  document's previous update). Checks (writer): `pnpm -r build`/`typecheck`/
  `test` pass (core 307, mcp-runtime 137, wallapop 128, cli 212, panel 313).
- 2026-11-24: T4 done inline (one doc file, design settled):
  `docs/adapter-guide.md` gains "When the service rotates a credential" and
  section 3 points to it.

- 2026-11-24: native review of `a058507..f31d95f`: risk high, consent granted,
  four lenses, approved and acknowledged. Non-blocking test gaps left: no
  wallapop test that a later login reuses the rotated token after
  `persistCredential` rejects (`inFlight` is cleared in `finally`,
  `auth.ts:160`); no `capture` test for a failing store write (covered in the
  runtime and `check`); the capture env-refusal test lacks a positive signal
  that the call ran.

## Next step

Feature complete. Then the user decides on merging to `main`
and a release (core, mcp-runtime, cli, wallapop). Then step 2 of the Telegram
plan: one live connection per session.

## Live check (2026-11-24)

Branch build against the owner's real Wallapop account, two `pontix check
wallapop` runs: both ok, and the stored refresh token's ciphertext changed on
each (`8eeb76b55d1c` -> `292a226060c8` -> `b092b97352a8`), so Wallapop rotates
the refresh token on every exchange and write-back persists it. The old token
is not revoked on use: `serve` processes started at 13:02 and 13:44 (before
`a058507`, so still discarding the rotated token) each exchanged the same
stored token at startup and reported ready, and the first check at 14:58
exchanged that same token again successfully. Several processes sharing one
Wallapop account is therefore safe today; one-connection-per-session is needed
for Telegram, not for Wallapop.
