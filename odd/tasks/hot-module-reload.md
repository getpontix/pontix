# Hot module reload

## Objective

Switching a connector on or off in the panel takes effect in a running
`pontix serve` within seconds: its tools appear or disappear and the MCP client
is told through `notifications/tools/list_changed`, with no reconnect.

## Problem and why

`pontix serve` reads `panel.json` once at startup
(`packages/cli/src/index.ts:389`) and freezes the module set in
`startModules` (`packages/mcp-runtime/src/server.ts:122`). The panel writes
`panel.json`, the server never sees it, and the user has to reconnect the MCP
server (`/mcp` in Claude Code) after every switch. Credentials already reload
in place (`reload.ts`); the module set should too.

## Design

- **Scope of the watch**: only when no module is named on the command line.
  `pontix serve wallapop` keeps today's fixed set and never reads `panel.json`.
- **Candidates**: every installed adapter is loaded (imported) at startup and its
  credentials resolved then, before `scrubDeclaredCredentials` clears the
  environment, so a module enabled later can still use env credentials.
  Loading is not starting: a disabled module opens no session and calls no
  upstream.
- **Runtime**: `startModules` keeps a mutable map of started modules and gains
  `setEnabled(ids)`. Enabling starts the module (`start()`, same gating for
  writes and third-party data) and registers its tools on every live
  `McpServer` (one on stdio, one per session on HTTP), keeping the tool
  handles. Disabling removes the handles and retires the module's accounts,
  which close their sessions once in-flight calls return. The SDK sends
  `tools/list_changed` on register and remove. New HTTP sessions build from the
  current set.
- **Rate limiter**: kept per module id across disable/enable, so toggling does
  not reset a module's budget.
- **Status**: `pontix_status` and the status file reflect the current set
  after each change; the status tool no longer says "as measured at startup".
- **Watch**: `panel.json` is polled like the credential store (stat stamp,
  2 s, unref'd timer, `running` guard). An unreadable or half-written file
  keeps the current set (it never means "serve everything" at runtime). A
  deleted file means every installed module, as at startup. An empty list
  serves no modules (only `pontix_status`) instead of crashing.
- **Failed start**: a module that fails to start on enable is reported as
  unavailable with no tools and retried with the existing backoff.
- **Panel**: writes `panel.json` atomically (temp file + rename).

## Scope

- In: runtime dynamic set, CLI watch, atomic panel write, docs, live check in
  Claude Code.
- Out: installing or uninstalling adapters at runtime (a newly installed
  package still needs a restart), hot-reloading `--allow-writes` or other
  flags, per-account enable/disable.

## Constraints

- Adapters untouched; adapter contract unchanged.
- Existing credential reload, account drain and gating rules keep working.

## Tasks

- [x] T1 runtime: dynamic module set in `@pontix/mcp-runtime` (`setEnabled`,
  tool handles per live server, retire on disable, per-id rate limiter,
  status updates, HTTP sessions), with tests.
- [x] T2 cli: load all installed adapters as candidates, resolve credentials up
  front, watch `panel.json` and call `setEnabled`; unreadable keeps the set,
  empty list serves none; named modules unchanged; tests.
- [x] T3 panel: atomic `panel.json` write, with a test.
- [x] T4 docs and live check: docs say switching needs no reconnect; in Claude
  Code, enable/disable DUIN in the panel and see its tools appear/disappear
  without `/mcp`.

## Acceptance criteria

- Enabling a module in the panel makes its tools callable in a connected client
  without reconnecting; disabling removes them; the client receives
  `tools/list_changed`.
- A call in flight when its module is disabled completes; the session closes
  afterwards.
- A truncated `panel.json` changes nothing.
- `pnpm -r test`, `pnpm -r typecheck`, `pnpm -r build` pass.

## Checks

- TDD: not configured for this project (no project or session setting);
  ordinary functional checks. Runner: vitest via `pnpm --filter <pkg> test`.
- Per task: the touched packages' tests, `pnpm -r typecheck`, `pnpm -r build`.
- Delivery: forecast ~700 authored lines across four tasks, over the ~400 line
  budget; delivery strategy ask-on-risk with the chain strategy cached from
  this project (`feature-branch-chain`, user, 2026-11-20): tasks accumulate on
  `feat/hot-module-reload`, one merge to `main` at the end.

## Progress

- 2026-11-23: user asked for the feature after hitting the reconnect on enabling
  DUIN. Mapped cli startup, runtime start/register, credential reload, status
  and gating (delegated read-only map). Branch `feat/hot-module-reload` from
  `main` (`1a1331e`).

- 2026-11-23: T1-T3 done. Route: delegated direct, one writer (writer trigger:
  `server.ts`, `startup.ts`, `tools.ts`, `http.ts`, `module-accounts.ts`,
  cli `index.ts`/`enabled.ts`/`watch-enabled.ts`, panel `config.ts`, plus tests).
  Commits: `973e062` runtime dynamic set, `d8c4ec7` cli watch, `ba4d8b5` atomic
  panel write. Checks (writer, foreground): mcp-runtime 116, cli 205, panel 313
  tests pass; `pnpm -r typecheck`, `pnpm -r build`, `pnpm -r test` pass. Parent
  spot check: mcp-runtime 116/116. Deviation: the e2e test expecting "No module
  is enabled" now asserts an empty list serves only `pontix_status`.
- 2026-11-23: native review of `main..ba4d8b5`: risk high, consent granted,
  four lenses, approved and acknowledged (authority burned). Non-blocking
  follow-ups worth doing: watcher baseline stamp taken after the startup read
  can miss a change in between (`watch-enabled.ts:31-33`); a retire racing an
  account sync in `module-accounts.ts:91-93`; startup-failure guard in
  `server.ts:264-269`; plus readability suggestions.

- 2026-11-23: live check in Claude Code passed. After one reconnect onto the new
  build (serve pid started 15:03:46), DUIN switched on in the panel: its seven
  tools were announced to the client and `duin_list_plans`, `duin_get_plan` and
  `duin_list_workouts` answered, with no `/mcp` reconnect. Docs part of T4
  pending (`packages/panel/README.md:285`, `docs/architecture.md:61`,
  `docs/positioning.md:86` still say a restart is needed).

- 2026-11-23: T4 and the review follow-ups done. Route: delegated direct, one
  writer. Commits: `bdcc9ea` cli watcher stamps `panel.json` before the startup
  read and hands the stamp to the watcher (test: change between read and first
  tick is applied); `b2298d0` mcp-runtime closes a session that finishes opening
  after its module was retired, and a reload that finishes on a dismissed runtime
  (`retire-race.test.ts`, both fail without the fix); `18e71dc` docs (panel
  README, README, architecture, positioning). `server.ts` startup-failure guard
  left as is: the condition is correct and covered, the comment already says why.
  Checks (foreground): mcp-runtime 118, cli 206, panel 313 tests pass;
  `pnpm -r typecheck`, `pnpm -r build`, `pnpm -r test` pass.

- 2026-11-23: native review of `ba4d8b5..6adfc26` (review fixes and docs):
  risk high, consent granted, four lenses, approved and acknowledged. One
  non-blocking note left: a `runtime.close()` that throws after a retire is
  recorded as an account problem (`module-accounts.ts:161-164`).
- 2026-11-23: fast-forwarded to `main`; `81ea297` chore(release): mcp-runtime
  0.3.0, cli 0.4.0. Release workflow dry run listed only those two; the real
  run (45193606536) published both.

## Next step

Done. Feature closed.
