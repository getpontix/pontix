# Exclusive sessions

## Objective

A connector can declare that its upstream allows only one live connection per
account. Pontix then guarantees at most one open session for that
(module, account) across every `pontix serve` process on the machine and across
reloads inside one process.

## Problem and why

Telegram's user API kills a session used from two connections at once
(`AUTH_KEY_DUPLICATED`). Today:

- Every MCP client spawns its own `pontix serve` (stdio), and each opens every
  enabled module's sessions eagerly at startup (`server.ts`, `start()`), so two
  Claude Code sessions mean two upstream connections.
- Inside one process, a credential reload opens the new session before closing
  the old one (`runtime.ts:207-249`), and a disable then enable can overlap
  with a draining session.

Step 2 of the Telegram plan; Telegram itself is step 3. The live check of
2026-11-24 showed Wallapop does not need this (old refresh tokens stay valid),
so only connectors that declare it are affected.

## Design

- **Declaration**: `Adapter.exclusiveSession?: boolean` (data, next to `oauth?`
  in `packages/core/src/adapter.ts`). Default false: nothing changes for
  existing connectors.
- **Cross-process lock**: one lock file per (module, account) under the config
  directory, e.g. `locks/<module>@<account>.lock`, created with `wx`, holding
  `pid:nonce`. Taken before `createSession`, released after the session's final
  close (retire, disable, shutdown, failed open). A lock is stale only when its
  pid is no longer alive (no age limit: it is held for the life of the
  session). Released only by its owner. Held across an in-process reload.
- **Losing process**: the account is reported unavailable with "in use by
  another Pontix process (pid N)"; it retries until the lock frees (poll, not
  the bounded start backoff), then opens normally.
- **Close before open (exclusive modules only)**: a reload drains in-flight
  calls (bounded wait), closes the old session, then connects. If the new
  connect fails the account is unavailable and retried; the "keep the working
  session" guarantee does not hold for these modules (documented). Disable then
  enable waits for the old session to close before opening.
- **Status**: `pontix_status` and `status.json` show the reason and the holder
  pid.

## Scope

- In: flag, lock, losing-process behaviour, close-before-open, status, docs,
  tests including two real processes.
- Out: a shared daemon (`serve --http` already exists; making clients use it is
  later), Telegram itself, panel UI changes beyond what status already shows.

## Constraints

- Connectors without the flag behave exactly as today; existing reload tests
  keep passing.
- Adapters still import only `@pontix/core/adapter`.

## Tasks

- [ ] T1 core + mcp-runtime: `exclusiveSession` flag; session lock (acquire,
  owner-only release, pid-liveness staleness); exclusive accounts take it
  before connect and release after final close; losing process reports the
  holder and retries until free; status shows it. Tests, including two
  processes.
- [x] T2 mcp-runtime: close-before-open on reload and on disable/enable for
  exclusive modules, bounded drain of in-flight calls. Tests.
- [x] T3 docs: adapter guide (when to declare it, the lost reload guarantee),
  architecture note.
- [x] T4 shared serve for the owner: one `pontix serve --http` on loopback kept
  running by launchd, Claude Code pointed at `http://127.0.0.1:7800/mcp`
  instead of spawning stdio servers (backup of `~/.claude.json` first); docs
  for the setup; live check that two Claude Code sessions share one upstream
  session. Authorized by the owner 2026-11-24.

## Acceptance criteria

- Two `pontix serve` processes with an exclusive module: exactly one holds the
  session; the other reports the holder pid and takes over within seconds of
  the first exiting.
- A credential reload of an exclusive module never has two sessions open.
- Non-exclusive modules: behaviour and tests unchanged.
- `pnpm -r build`, `pnpm -r typecheck`, `pnpm -r test` pass.

## Checks

- TDD: not configured; ordinary functional checks. Runner: vitest via
  `pnpm --filter <pkg> test`.
- Delivery: forecast ~500 authored lines; ask-on-risk with the cached chain
  strategy (`feature-branch-chain`): branch `feat/exclusive-sessions`, stacked
  on `feat/credential-write-back` (not yet merged).
- Review: RDD on. Base for the first slice: `d8d326e`.

## Progress

- 2026-11-24: owner decided Telegram ships as an installable connector with
  explicit personal-use terms. Mapped process model, session lifecycle and
  reload ordering (delegated read-only map). Branch `feat/exclusive-sessions`
  from `feat/credential-write-back` (`7ae0d4f`).

- 2026-11-24: T1 done. Route: delegated direct, one writer (writer trigger:
  core `adapter.ts`, mcp-runtime `session-lock.ts`/`module-accounts.ts`/
  `runtime.ts`/`startup.ts`/`server.ts`/`options.ts`/`reload.ts`, cli
  `index.ts`, plus tests). Commit `61b8426`: lock at
  `~/.config/pontix/locks/<module>[@<account>].lock` (`PONTIX_LOCKS_DIR`
  override), `pid:nonce`, stale only when the pid is dead, single breaker via a
  `.break` file, owner-only release, released on final close and on process
  exit; losing account polls every 2 s with no retry cap; real two-process
  e2e (`cli/src/e2e-exclusive.test.ts`). Checks (writer): core 307,
  mcp-runtime 153, cli 213, `pnpm -r build`/`typecheck`/`test` pass. Parent
  spot check: mcp-runtime 153/153.
- 2026-11-24: native review of `49a2b5c..61b8426` (836 lines): risk high,
  consent granted, four lenses, approved and acknowledged. Warnings to fix
  with T2: dismiss releases the lock while sessions swapped out by an earlier
  reload are still open (double connection); pid reuse after a crash or
  reboot leaves a lock that never goes stale (and a restarted process can find
  its own pid in it); `heldBy: 0` sentinel and a dead pid shown as holder;
  `release()` drops the exit-cleanup entry of a newer owner. Suggestions:
  named retry constant, merged imports, options object for `ModuleAccounts`.
- 2026-11-24: owner clarified the main goal is personal use; publishing for
  others is secondary (risk notice at login and README only, no catalog).
  Open question to the owner: is Telegram in one Claude Code session at a time
  enough, or needed in several at once (shared daemon)?

- 2026-11-24: owner wants the same account in several sessions. Answer: a
  shared `serve --http` (already exists) instead of one stdio server per
  client; the lock stays as a safety net. Multi-account already works (the
  lock is per account). Owner agreed to T2 as planned, then T4.

- 2026-11-24: T2 and T1 review fixes done. Route: delegated direct, same
  writer. Commits: `e917db4` lock kept until the last session closes, content
  `pid:nonce:bootTime:startTime` (stale on dead pid, reboot, own pid with a
  foreign nonce, or a different start time), typed busy result, owner-only
  exit entry, options object for `ModuleAccounts`; `7cf6e21` close-before-open
  for exclusive modules with a 30 s drain. Checks (writer): core 307,
  mcp-runtime 172, cli 213, all pass. Parent spot check: 172/172.
- 2026-11-24: native review of `c290a8c..7cf6e21` (687 lines): risk high,
  consent granted, four lenses, approved and acknowledged. Warnings fixed in
  `0f3f4dd`: exclusive reloads serialized per runtime, `close()` during a
  reload closes the fresh session and installs nothing, boot identity read
  from the kernel (`kern.boottime`, `boot_id`) instead of wall clock minus
  uptime, own pid decided on its nonce before the boot check, `ps` pinned to
  `TZ=UTC LC_ALL=C`, tests on the real probes, one shared lock parser, clearer
  names. Checks: mcp-runtime 180, all packages pass. Parent spot check:
  180/180. Assessment of `7cf6e21..0f3f4dd`: medium, under budget (337),
  pending in the next slice.
- 2026-11-24: T3 done inline (two doc sections, design settled):
  `docs/architecture.md` "Exclusive sessions" under several accounts,
  `docs/adapter-guide.md` "When the service allows one connection per
  account".

- 2026-11-24: `beb409c` (last review warnings): macOS boot identity from
  `kern.bootsessionuuid`, failed close logged and lock still released, polling
  instead of sleeps in tests. mcp-runtime 181, all pass; parent spot check
  181/181. Assessment of `2ff98b6..beb409c`: under budget, pending.
- 2026-11-24: T4 done for the owner (outside the repo, authorized):
  LaunchAgent `~/Library/LaunchAgents/dev.pontix.serve.plist` runs
  `serve --http` with the owner's flags (`--allow-writes=duin,wallapop
  --allow-third-party-data`), log `~/.config/pontix/serve.log`; `/health`
  answers `{"ok":true,"modules":2}`. Claude Code entry switched to
  `{"type":"http","url":"http://127.0.0.1:7800/mcp"}` in both `~/.claude.json`
  and the active Orca profile's `.claude.json` (the one `CLAUDE_CONFIG_DIR`
  points at); backups `*.bak-pre-pontix-http` next to each, stdio entry also
  saved as `~/.config/pontix/claude-mcp-stdio-entry.json`. `claude mcp get
  pontix`: http, connected. Restarting the service logs one Wallapop
  write-back and no reload. The three stdio `serve` processes still running
  belong to open Claude Code sessions and end with them. README gains "One
  shared server for every client on this machine".
- Rollback: restore the `.claude.json` backups, then
  `launchctl bootout gui/$(id -u)/dev.pontix.serve` and delete the plist.

- 2026-11-24: native review of `2ff98b6..7302256`: risk medium, consent
  granted, approved and acknowledged. Its warning (a lock in the old
  boot-id format read by a new build during an upgrade) does not apply: no
  connector declares `exclusiveSession` yet and `~/.config/pontix/locks` does
  not exist, so no old-format lock is on disk. Test gaps left as suggestions:
  darwin boot-uuid parsing, the warning log on a failed close, a direct
  assertion that the second reload is held back.

## Next step

Feature complete. Then the owner decides merging both branches to
`main` and a release; then step 3, the Telegram adapter.
