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
- [x] **T2 — the binaries.** `conduit` → `pontix`, `conduit-panel` →
      `pontix-panel`, including every doc and test that invokes them.
      *Route: delegated writer, merged with T4 and T6 into one work unit — they
      are all names the outside world sees, and splitting them would have meant
      three commits that each leave the suite red.*
- [x] **T3 — the environment prefix.** `CONDUIT_*` → `PONTIX_*` across
      credential specs, the panel, the secret store and `docker-compose.yml`,
      with the operator's migration spelled out in the README.
- [x] **T4 — the tool and the catalogue.** `conduit_status` → `pontix_status`,
      and `catalog.json`.
- [x] **T5 — the prose.** README, `docs/`, adapter READMEs, code comments.
- [x] **T6 — the exported identifiers.** `ConduitError` (88 uses),
      `ConduitErrorCode` (3) and the remaining bare `Conduit` names.

T6 was missing from the first draft of this list, and the review of T1 is what
found it: the acceptance criterion below demands that a case-insensitive search
for the old name return nothing outside historical documents, and that is
unreachable while the error class every adapter throws is called `ConduitError`.
The gate was impossible as written. No file in the repository carries the old
name in its filename, so there is nothing to rename on disk.

## Follow-ups this rename surfaced but does not fix

The review of T1 raised six findings against `packages/cli/src/adapter-contract.ts`
that are **not** caused by the rename — they are pre-existing gaps in the
adapter-boundary check that a close reading of a renamed file exposed. They are
recorded here so they are not lost, and deliberately left out of this feature so
a rename does not turn into a redesign.

- `HOST_IMPORT` misses a bare side-effect import with no `from` clause, and
  misses deep subpaths of the host package other than `/adapter`. Either form
  reaches the host surface while the check reports clean.
- The regex hard-codes the scope instead of deriving it from `HOST_IMPORT_ENTRY`,
  which is exactly why both had to be listed as "must move together" above.
- A backtick template-literal specifier is not recognised.
- The regex is not comment-aware, so a commented-out import *is* flagged, which
  contradicts the guide's promise that prose is never flagged. Whichever
  behaviour is intended, no test pins it.
- The sanity threshold of `30` in `adapter-contract.test.ts` is unexplained and
  coupled to today's adapter count.
- `adapter-contract.test.ts` imports from `node:fs` twice.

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

Committed as `d429d46`. Reviewed under lineage `review-61f4162d52239792` —
assessed **high** on a range covering `213d220`, `2cccece` and `d429d46`, four
lenses, approved, acknowledged, authority burned. The two pieces of risk
evidence were `adapters/gcal/src/auth.test.ts` and `packages/cli/src/index.ts`,
where the only change was an import specifier; the assessor reads paths, not
semantics.

Nine advisory findings, none blocking. Two mattered: the missing `ConduitError`
task above, and the observation that `docs/` now instructs connector authors to
import a package that no longer exists in the workspace — which is T5, and is
the reason T5 is not merely cosmetic.

The domain is **pontix.dev**, confirmed available by the operator on 2026-11-13.

**T2, T4 and T6 are done**, as one work unit of about 80 files. Verified by the
parent: `pnpm -r build` and `pnpm -r typecheck` clean, `pnpm test` 854 passed,
and `inspect` lists all four connectors.

The writer found what this plan missed. T4 was written as "rename
`conduit_status`", but the runtime never held that string: it built the name
from `qualifiedToolName("conduit", "status")` in `packages/mcp-runtime/src/tools.ts`.
Renaming only the occurrences the plan listed would have left the tool
registered under the old name while every test asserting on it passed — the
same shape of failure as the `SCOPE` constant in T1, and the second time in this
rename that the dangerous line was the one holding a *fragment* of the name.

Four mcp-runtime tests failed first, on sorted tool-list assertions:
`pontix_status` sorts after `playtomic_*` where `conduit_status` sorted before.
The expected arrays were reordered. That is an assertion following a rename, not
a regression.

### Left on the old name deliberately

| What | Why |
| --- | --- |
| `~/.config/conduit/`, `conduit.env`, `conduit.key` | Renaming them orphans a credential store holding a live Google refresh token. Belongs with T3, and only with a migration an operator can follow. |
| `x-conduit-token`, the `conduit_panel` cookie, `conduit.locale` | Operator- and client-visible names. Renaming the cookie logs the operator out of their own panel; it belongs with T3's migration note. |
| gcal `*.live.json` fixtures | They hold text captured from a real account, including an event titled "Creado por conduit via MCP". Editing them would make a recorded measurement claim something the account never returned. **Permanently out of scope.** |
| the root `conduit-mcp` package name and the checkout directory | Neither is published or imported. The directory is the operator's to rename. |

Committed as `eafb27f`. Reviewed under lineage `review-e0695db5357de5bb` —
high, four lenses, approved, acknowledged, authority burned. Seven advisory
findings, none blocking, and one of them is a real defect this plan must fix.

**All four lenses independently flagged `packages/panel/docker-compose.yml`.**
Renaming both the Compose project and the named volume changes the effective
Docker volume, so an existing deployment's next `docker compose up` mounts an
empty `/data` — which holds the enabled-modules config and the panel's
credential file. The old volume is orphaned rather than deleted, so nothing is
destroyed, but the panel comes up looking wiped.

That contradicts this plan's own stated reason for leaving `~/.config/conduit/`
alone. The principle was "do not orphan live operator data", and the compose
rename orphans exactly that. **T3 carries the fix**, because T3 is where the
operator migration is written; the rename stays, and the migration comes with
it.

Three findings are deferred rather than fixed, and the reason is the same for
all three: nothing is published, so no consumer exists to break.

- No deprecated `conduit` bin alias. An MCP client that spawns `conduit serve`
  from its own configuration fails with command-not-found until its config is
  edited. That client is the operator's own, and editing it is part of this
  migration rather than a surprise.
- No deprecated `ConduitError` alias. No out-of-tree adapter exists yet.
- `"pontix"` is now hand-written as a literal in several independent places —
  the status tool's prefix, four logger scopes and the MCP server name. This is
  the same hazard that bit this rename twice, and deriving them from one
  exported constant is the right fix. It is recorded with the other
  contract follow-ups above rather than widening this feature.

**T3 is done**, 50 files. Verified by the parent: build and typecheck clean,
`pnpm test` 854 passed, and `inspect` now reports `PONTIX_GCAL_CLIENT_ID`,
`PONTIX_GCAL_CLIENT_SECRET` and `PONTIX_GCAL_REFRESH_TOKEN` as what the module
needs.

The compose-volume defect the review found is fixed the way this plan asked:
the new names stay and the migration is written beside them, in
`docker-compose.yml` and in the README. The copy runs before the first
`docker compose up`, it is verified by listing the new volume, and removing the
old one is the last step and conditional on the operator confirming their
modules are back.

**There is no fallback to the old names, by design.** A variable still spelled
`CONDUIT_*` is ignored, which surfaces as a missing credential rather than as
stale data being read. An implicit fallback would hide whether the migration
happened at all, which is the failure this project spends the most effort
avoiding — a thing that silently did not happen, reported as a thing that did.

`README.md` gained one new section, `## Migrating from the conduit name`, and
nothing else in it was touched. That leaves the README **temporarily
inconsistent with itself**: its Quick start and HTTP table still name
`CONDUIT_*` and the `conduit` binary. T5 closes that, and until it does the
migration section contradicts the page it sits on.

Two findings for later, both from the writer rather than the review:

- `.env.example` advertised the key path as `~/.config/conduit.key`, outside the
  store directory. No code defaults that path, so only the advice and the
  migration `mv` cover it.
- Internal `mkdtemp` prefixes in tests (`conduit-secrets-`, `conduit-capture-`)
  still carry the old name. They are invisible to an operator, but they will
  appear in the case-insensitive search the acceptance criterion names.

Confirmed while reviewing the diff: **no adapter reads `process.env`.** The only
two matches are comments in mercadona and playtomic saying exactly that.

### The review of T3 found six defects, and they were fixed

Three lenses independently found the same one, and it was **confirmed to apply
on the operator's own machine**: `~/.config/pontix/` already existed, holding
the `status.json` that running `inspect` after the rename had written. The
documented `mv -n ~/.config/conduit ~/.config/pontix` therefore would not have
refused — `mv` moves a directory *into* an existing target, so the store would
have landed at `~/.config/pontix/conduit/secrets.json`, one level too deep, and
the README's own later check would have reported it missing *after* the move.

The migration now moves the entries rather than the directory, and the parent
verified the replacement against a replica of the real state rather than taking
the writer's word for it:

| Case tested | Result |
| --- | --- |
| target already holds `status.json`; source holds a file, a dotfile and a subdirectory | everything landed flat, nothing nested, old directory removed |
| the same name exists in both | `mv -n` skipped it, the original stayed in the old directory, and `rmdir` refused — so nothing was lost and the operator's check reports "old dir: still here" |

The other five:

- **Skipping the move does not fail loudly — it fails open.** `panel.json` is
  what records which modules are enabled, and when it is absent `pontix serve`
  starts **every installed module**, including ones the operator had switched
  off, with nothing warning anybody. Step 2 now carries that warning.
  `readEnabledIds` itself is untouched: that behaviour is pre-existing and
  deliberate, and the defect was documentation claiming the opposite.
- **The migration's intro promised more than the steps deliver.** It said every
  skipped step "fails loudly". Two do not. The intro now names which failures
  are loud and which are quiet, instead of flattening them into a reassurance.
- **The secure-cookie switch failed open.** The passphrase used `${VAR:?...}`
  and the secure-cookie flag fell back to `false`, so an operator still
  exporting the old variable behind a TLS proxy got a session cookie with no
  `Secure` attribute. It now fails loudly like the passphrase.
- A line in `e2e-hub.test.ts` was renamed only halfway.
- **Nothing proved the no-fallback design.** Every test had been renamed
  mechanically, so a compatibility shim silently reading `CONDUIT_*` would have
  passed the whole suite. There is now a test that sets an old-prefix variable,
  leaves the new one unset, and asserts the failure names the new variable. It
  was made to fail first, against a deliberately planted shim, and the red was
  observed before the green.

Still wrong and left for T5: `packages/panel/README.md` names
`CONDUIT_PANEL_SECURE_COOKIES` at two places. It is a variable name rather than
prose, so it is a missed rename, not cosmetics.

### A second review of T3 found three more, all of them fail-open

The first review fixed the migration; this one found that the fixes were
incomplete in ways that matter more than the originals.

- **The secure-cookie guard only covered Docker.** `9e67316` gave the Compose
  file a `${VAR:?}` guard and left `packages/panel/src/index.ts` reading the
  variable directly, treating anything other than the literal `true` as `false`.
  The operator runs the panel **as a bare process**, so the fix covered the path
  they do not use and missed the one they do. `resolveSecureCookies` now refuses
  an unset or unrecognised value in both paths, case-sensitively. An explicit
  `false` stays valid for loopback. The insecure choice became something the
  operator states rather than something they fall into — the same principle as
  `delete_event`'s title guard.
- **A leftover `CONDUIT_HTTP_TOKEN` is silently dropped.** Verified in the code
  rather than assumed: off loopback `resolveHttpMode` refuses to start without a
  token, so that case is loud; on loopback, which is the default, the hub starts
  with no token and nothing says so. A setup behind a reverse proxy or a tunnel
  loses its authentication quietly. The behaviour is pre-existing and stays; it
  is now named in the migration's list of quiet failures. Losing the host
  allowlist is the milder half — it falls back to the bound address, so a proxy
  sending its own Host gets rejected, which is noisy.
- **The migration failed its own completion check in the common case.** Both
  config directories hold a `status.json`, confirmed against the operator's real
  machine, so `mv -n` skipped it, `rmdir` refused, and the check reported
  `old dir: still here` although everything that mattered had moved.

That last fix was then **corrected again by the parent**, and the reason is
worth recording. The writer resolved it with `rm -f` on the old `status.json`
inside the paste-able block, guarded by the new copy existing. Two things were
wrong with that. It deleted the operator's older file in favour of one that this
session's own `inspect` runs had incidentally created, and it put a deletion
inside a block whose own prose promised nothing would be deleted.

The block now deletes nothing. The verification names `status.json` as the
leftover, explains that it is a regenerated cache, and the removal is a separate
labelled step the operator runs *after reading that*. There is no `rm -r`
anywhere in the migration, and the one `rm` names a single file: a step that
could remove a credential store should not be easy to paste past.

Verified by the parent against a replica of the real directory listing, with a
scratch `HOME`: every entry moved flat including the dotfile and the icons
directory, `secrets.json` and the key arrived byte-identical, nothing nested,
the check reported `status.json` as the only leftover, and the operator's
explicit step cleared it. `pnpm test` 858.

**T5 is done**, 16 Markdown files, and the suite stayed at 858 because no code
was touched. The three things that made it urgent rather than cosmetic are
closed: `packages/panel/README.md`'s quick-start command no longer launches the
panel with no passphrase, its configuration table is no longer half-renamed, and
`docs/adapter-guide.md` no longer tells a connector author to import a package
that does not exist.

`README.md` finally says what the name means — "from *pons, pontis*, the Latin
for bridge" — which had been missing since the project was called conduit and
was never explained either.

Three files were renamed that the task list did not name: `CLA.md`,
`LICENSING.md` and `adapters/gcal/src/__fixtures__/README.md`. The first two
are the right call because nothing has been signed under either name — there is
no remote and no contributor other than the owner.

The fixtures README needed a judgement the writer flagged rather than hid. Its
prose now names `pontix capture gcal`, but the capture it describes ran before
the rename, and the payloads beside it still hold an event titled "Creado por
conduit via MCP". The command is named as it is today because that is what a
reader can run; a sentence was added saying the capture predates the rename, so
the discrepancy is explained rather than discovered. The payloads themselves are
untouched, as they must be.

`README.md`'s migration section keeps every old name inside it. Forty hits
remain there and nowhere else in Markdown, which is the point of the section.

### Where the old name still lives, and why

| What | Why it stays |
| --- | --- |
| `README.md`'s migration section | Naming the old variables is the section's entire purpose |
| gcal `*.live.json` fixtures | Captured from a real account; editing them would falsify a measurement |
| the root `package.json` name `conduit-mcp` | Not published and not imported; renaming it is cosmetic |
| the checkout directory | The operator's to rename, and nothing depends on it |
| internal `mkdtemp` prefixes in tests | Invisible to an operator; recorded as a follow-up |
| `odd/tasks/*.md` from closed features | Dated records quoting measurements taken under the old name |
