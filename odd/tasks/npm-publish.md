# npm publish readiness

## Objective

Make the Pontix packages publishable to the `@pontix` npm org so connectors can
be installed from npm and updated independently when an upstream API changes.
This feature prepares and proves the packages; it does **not** run
`npm publish` (an outward-facing, irreversible step the owner triggers).

## Problem and why

Adapters are separate versioned packages loaded from `node_modules`, and the
install path was proven from tarballs on 2026-11-13, but three adapters are
`private: true`, versioning is undecided, and nobody has audited what each
tarball would expose. Publishing makes the packaged source public even while
the GitHub repo stays private. A later feature (live npm catalog with
"update available" in the panel) depends on this one.

## Scope

- In: `package.json` publish metadata for core, mcp-runtime, cli and the
  live-verified adapters (gcal, duin, wallapop); tarball content audit; a
  versioning convention; a release doc; an out-of-repo install proof.
- Out: running `npm publish`, the panel catalog/update feature, CI release
  automation, mercadona (field names unconfirmed; stays private), panel
  (stays private), `_template`/`_parked`.

## Constraints

- Independent per-package versions (owner-approved recommendation): a fix to
  one adapter ships as that adapter's patch release only. Internal deps use
  `workspace:^` (see memory `publish-contract`); no package at 0.0.x.
- No new release tooling unless needed: `pnpm -r publish` already skips
  versions present on the registry.
- Tarballs must not contain unscrubbed captures, secrets, tests or local
  paths.
- TDD: off for this repo. Runner: `pnpm -r test`.
- Delivery strategy: `ask-on-risk`; forecast ~150 authored lines (mostly
  metadata and docs).

## Tasks

- [x] T1 Publish metadata (route: delegated direct, writer trigger: 6+
  manifests plus docs). Remove `private` from duin and wallapop; add
  `files`, `publishConfig.access: public`, `repository`, `homepage`,
  `bugs`, `engines` where missing; confirm `workspace:^` internal deps.
- [x] T2 Tarball audit: `pnpm pack` every publishable package and list the
  contents; nothing outside `dist`, `mappers.json`, README, LICENSE,
  package.json; fixtures and tests excluded.
- [x] T3 Versioning and release doc: `docs/releasing.md` describing
  independent versions, when to bump, and the exact publish command.
- [x] T4 Install proof: install the packed tarballs into an empty directory
  outside the checkout and confirm `pontix inspect` reports duin, gcal and
  wallapop.

- [x] T5 Core as a peer dependency of adapters (owner decision 2026-11-18;
  route: delegated direct, writer trigger: manifests, two contract tests and
  docs). Adapters declare `@pontix/core` in `peerDependencies` (`workspace:^`)
  and `devDependencies` so one core instance is shared with the cli and
  `instanceof PontixError` holds across packages; the adapter dependency and
  publish contracts enforce it.
- [x] T6 First publish of the six packages (owner authorized 2026-11-18),
  after merging this branch into `main`.

## Acceptance

- `pnpm -r test`, `pnpm -r typecheck`, `pnpm -r build` pass.
- Every publishable tarball contains only runtime files.
- Out-of-repo install discovers the three adapters.
- `docs/releasing.md` lets the owner publish with one documented command.

## Progress

- 2026-11-18: branch `feat/npm-publish` from `main` (`730f977`).

- 2026-11-18: T1-T4 done in one delegated work unit (route: delegated
  direct, writer trigger: 6 manifests plus docs). Evidence: `pnpm -r build`,
  `pnpm -r typecheck`, `pnpm -r test` pass (core 222, cli 166, duin 131,
  gcal 133, wallapop 95, runtime 76, panel 225). `pnpm pack` of the six
  packages holds only dist, mappers.json (adapters), README, LICENSE and
  package.json; no tests or fixtures; no absolute paths or secrets found.
  `pnpm -r publish --dry-run --no-git-checks` lists exactly the six packages.
  Installing the six tarballs into an empty directory outside the checkout and
  running `pontix inspect` reports modules duin, gcal, wallapop. The cli
  depends on private adapter-mercadona only as a devDependency (tests); its
  "no modules installed" hint now names adapter-duin. Homepage set to
  https://pontix.dev; LICENSE copied into each published package. pnpm's
  default publish branch is `master`, so publishing from main needs
  `--publish-branch main` (documented in docs/releasing.md).

- 2026-11-18: work unit split for review into `22dd5f3` (six LICENSE copies)
  and `e7f39d1` (publish metadata, docs, cli hint). RDD: `e7f39d1` high risk,
  4-lens review approved and acknowledged; its one actionable warning (the
  publish command lacked `--publish-branch main`) fixed in `b687bbe`.
  `22dd5f3` hit `lens_context_budget_exceeded` (≈4,000 lines of licence
  text); verified deterministically instead: all six copies are byte-identical
  to the root LICENSE. Parent spot check: `pnpm -r publish --dry-run
  --no-git-checks` lists exactly the six packages.

- 2026-11-18: T5 done (route: delegated direct, writer trigger: six
  manifests, two contract tests, docs). Adapters (duin, gcal, wallapop,
  mercadona, _template, _parked/playtomic) now have no `dependencies`;
  `@pontix/core` is a `peerDependencies` and `devDependencies` entry, both
  `workspace:^`. Contract: `offendingDependencies` flags every `dependencies`
  entry and any non-core peer; new `lacksCorePeer` requires the core peer;
  `offendingWorkspacePins` also judges peers. Evidence: `pnpm install
  --offline`, `pnpm -r build`, `pnpm -r typecheck` clean; `pnpm -r test`
  passes (core 222, cli 176, duin 131, gcal 133, wallapop 95, mercadona 32,
  runtime 76, panel 225). Packed duin manifest: peerDependencies
  `@pontix/core ^0.1.0`, no dependencies. Out-of-repo install of the six
  tarballs: `pontix inspect` lists duin, gcal, wallapop; `npm ls @pontix/core`
  shows one core, deduped under every adapter, the cli and the runtime.

- 2026-11-18: T5 committed as `7af3fc4`; parent spot check: cli tests 176
  passed. RDD assess (base `dc99f84`): medium, `review_due` false
  (`under_budget`, 255 lines).

- 2026-11-19: T6 done. `main` fast-forwarded to `66f0861` (DUIN plan edit
  included); `pnpm -r build/typecheck/test` green; dry-run listed the six.
  Publishing needs 2FA (owner enabled a security key) and an interactive
  terminal; npm's staged publishing first created `0.0.0-stage` placeholders,
  then the owner's run published `0.1.0` of core, mcp-runtime, cli,
  adapter-duin, adapter-gcal and adapter-wallapop (`latest` = 0.1.0). Proof:
  clean install from npm in an empty directory, `npm ls @pontix/core` shows one
  deduped core, `pontix inspect` lists duin, gcal, wallapop.

- 2026-11-19: release pipeline on branch `ci/release-pipeline` (`16bbdb5`):
  `.github/workflows/release.yml`, manual dispatch on `main`, dry run by
  default, build/typecheck/test, `pnpm pack` then `npm publish` of each new
  version via npm Trusted Publishing (OIDC); docs/releasing.md updated.
  actionlint clean. RDD high, 4 lenses, granted, approved and acknowledged.
  Advisories: put publishing behind a GitHub environment with required
  reviewer; `npm view` treats any error as "not published"; pin actions to
  SHAs and npm to an exact version; package list is hard-coded; tarball path
  read from pnpm's human output; dry run does not exercise `npm publish`.

## Next step

Owner: push, then on npmjs.com add the trusted publisher (angeltonio/pontix,
release.yml) to each of the six packages. Optional: deprecate the
`0.0.0-stage` placeholders. Later: live npm catalog with "update available" in
the panel.
