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

- [ ] T1 core: `SecretStore` writes are lock + re-read + atomic write; a
  concurrent write from a second instance is not lost (test with two
  instances); stale lock handling.
- [ ] T2 core + mcp-runtime: `AdapterContext.persistCredential`; declared
  fields only; env-sourced refused with a log; no self-triggered reload; tests.
- [ ] T3 wallapop: persist the rotated refresh token; tests.
- [ ] T4 docs: adapter guide section on `persistCredential` and its rules.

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

## Next step

T1.
