# Product rename: conduit → Pontix

## Objective

Rename the product from "conduit" to **Pontix**, everywhere the old name is
load-bearing: the npm scope, the two binaries, the environment-variable prefix,
the MCP tool the runtime exposes, and the prose.

## Why, and why it had to happen before publishing

Two independent reasons arrived at the same conclusion on the same day.

**The name was already marked for replacement.** A decision recorded on
2026-09-29 says the project would stop being called "conduit" because it
collides with the Rust Matrix homeserver at conduit.rs. The name was deferred,
not cancelled, and work continued without it.

**npm forced the question.** `@conduit` is not available. Measured 2026-11-13
against the registry with an authenticated token and a negative control:

| Probe | Answer |
| --- | --- |
| `/-/user/org.couchdb.user:conduit` | `{"_id":"org.couchdb.user:conduit","name":"conduit"}` |
| `/-/user/org.couchdb.user:zzqx-no-existe-9f3k7-xyz` | `{"ok":false,"message":"Scope not found"}` |

Two tempting misreadings were ruled out before trusting that. An unscoped
package does **not** reserve the matching scope — `is-odd` and `chalk-pipe` both
exist as packages while their scopes answer `Scope not found` — so the
eight-year-old `conduit` package is not what holds the name. And
`npm org ls conduit` answering `{}` means "you are not a member", not "it does
not exist"; `babel` answers `{}` too.

So the choice was to cement a name already slated for replacement across 101
files, or to settle it. It was settled.

**The deadline is publication, not today.** Nothing is published, so this costs
a mechanical pass. After the first `npm publish` the old name is a name somebody
has installed, and changing it stops being an edit and becomes a breakage.

## Why Pontix

From *pons, pontis* — bridge. The Latin for a bridge-builder is *pontifex*,
"the one who makes the bridge", which is the project's job description: it
builds the span between an operator's own accounts and an assistant.

Three properties were required and all three hold:

- **Technological.** The `-ix` ending reads as infrastructure — Unix, Matrix,
  Helix, Traefik — rather than as a consumer app.
- **Simple to pronounce.** `PON-tix`. Two syllables, identical in Spanish and
  English, no accent, unambiguous when spelled aloud.
- **Free.** The npm scope and the unscoped package name are both available, and
  no software company carries the exact name; the nearest is an unrelated
  London web shop spelled `Pntix`.

Fifty-five other candidates were measured and rejected on the way, including
every short real word in the field — `ducto`, `axon`, `posta`, `nexo`,
`backplane`, `bulkhead`, `crossbar`, `patchbay` — which were all taken. That
saturation is the finding that justified an invented name.

## Scope

In: the npm scope on every manifest and import; the `conduit` and
`conduit-panel` binaries; the `CONDUIT_*` environment prefix; the
`conduit_status` tool the MCP runtime registers; `catalog.json`; the panel's
`docker-compose.yml`; every document and code comment.

Out: module ids (`gcal`, `mercadona`, `playtomic`, `wallapop`), any behaviour,
and the repository directory on disk — renaming the checkout is the operator's
call and breaks nothing if left alone.

Also out, deliberately: completed `odd/tasks/*.md` feature documents. They are
dated records, several quoting measurements taken under the old name, and
rewriting them would make the record claim a measurement that was never run.
This document is the entry in that trail that explains the change.

## Constraints

- **No credential data moves.** `CONDUIT_SECRET_KEY_FILE` names a path; only the
  variable is renamed, so the existing store at `~/.config/conduit.key` keeps
  working wherever the operator points the new variable. Nothing is re-encrypted
  and no secret passes through this change.
- **The operator's running setup breaks until their environment is updated.**
  gcal is live against a real Google account. Every launcher, shell profile or
  compose file exporting `CONDUIT_*` must be updated in the same pass, and the
  panel currently running with `CONDUIT_PANEL_PASSPHRASE` must be restarted.
- **`packages/cli/src/registry.ts:7` holds `const SCOPE = "@conduit"`.** It
  decides which installed packages count as connectors. Miss it and the CLI
  silently discovers nothing — a failure no type error catches.
- **`packages/cli/src/testing/installed-fixtures.ts:19`** builds a real
  `node_modules/@conduit` directory. The directory name is data, not an import.
- **`packages/cli/src/registry.test.ts`** matches error text with regexes that
  escape the slash (`@conduit\/adapter-unbuilt`).
- **`packages/cli/src/adapter-contract.ts`** carries
  `ALLOWED_ADAPTER_DEPENDENCIES`, `ADAPTER_IMPORT_ENTRY`, `HOST_IMPORT_ENTRY`
  and the `HOST_IMPORT` regex. They are the enforcement of the adapter
  boundary and must move together with the scope.
- **`conduit_status` is a protocol surface.** It is the tool an assistant calls
  to ask which modules came up. Renaming it changes what a client sees, which is
  acceptable only because nothing is published.
- The lockfile must be regenerated or `node_modules` keeps symlinks under the
  old scope.

## Tasks

- [x] **T1 — the npm scope.** Every manifest `name` and sibling dependency,
      every import specifier, the scope constants, the fixtures, the lockfile.
      Atomic: a partial rename does not build. *Route: delegated writer — the
      writer trigger fired at 84 non-trivial files.*
- [ ] **T2 — the binaries.** `conduit` → `pontix`, `conduit-panel` →
      `pontix-panel`, including every doc and test that invokes them.
- [ ] **T3 — the environment prefix.** `CONDUIT_*` → `PONTIX_*` across
      credential specs, the panel, the secret store and `docker-compose.yml`,
      with the operator's migration spelled out in the README.
- [ ] **T4 — the tool and the catalogue.** `conduit_status` → `pontix_status`,
      and `catalog.json`.
- [ ] **T5 — the prose.** README, `docs/`, adapter READMEs, code comments.

## Acceptance

- `pnpm install && pnpm -r build && pnpm -r typecheck && pnpm test` all pass,
  with the suite at its current size (854) or larger.
- `rg -i conduit` returns hits only in `odd/tasks/` historical documents.
- `pontix inspect` lists `gcal` with its three tools, proving `SCOPE` moved.
- The panel starts under `PONTIX_*` and still reads the existing key file.

## Checks

`pnpm install && pnpm -r build && pnpm -r typecheck && pnpm test`.
`pnpm lint` is a no-op in this repo and is not a check.

## Delivery

Strategy: `single-pr`. No git remote exists. Forecast about 900 authored changed
lines across five work-unit commits, which is over the ~400-line delivery budget
and is recorded here deliberately: the slices are the five tasks, and each is a
review boundary.

TDD: off for this repo. The existing suite is the regression net — this change
adds no behaviour, so a suite that passes before and after under a new name is
exactly the proof wanted.

## Progress

The npm organisation `pontix` was reserved before the first write, so the name
could not be taken while the rename ran: `npm org ls pontix` reports
`angeltonio - owner`.

**T1 is done.** 84 files, delegated to one writer, verified by the parent rather
than taken on report:

| Check | Observed |
| --- | --- |
| `pnpm test` | 854 passed, matching the base exactly |
| `pnpm -r build`, `pnpm -r typecheck` | clean |
| `rg '@conduit' -g '!*.md' -g '!odd/tasks/**'` | nothing |
| `node packages/cli/dist/index.js inspect` | still lists `gcal` with its three tools |

That last row is the one that matters. `SCOPE` in `registry.ts` is the only
place where a missed rename produces no type error and no failing test — it just
makes the CLI discover nothing. A green suite would not have caught it.

One file was renamed that the task list did not anticipate:
`packages/panel/catalog.json` names the wallapop package, so leaving it behind
would have pointed the panel at a package that no longer exists. It belongs with
the manifests, not with T4's catalogue work.

Markdown prose still holds 27 occurrences, all of it T5.
