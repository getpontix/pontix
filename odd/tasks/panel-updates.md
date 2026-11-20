# Panel: connector updates from npm

## Objective

The panel tells the operator when a newer version of an installed connector
(`@pontix/adapter-*`) is on npm, and updates it with one button when Pontix was
installed from npm.

## Problem and why

Connectors follow other people's APIs; when one changes, the fix ships as a new
adapter version on npm (first publish 2026-11-19). Today the panel shows no
versions, makes no registry calls and only prints `pnpm add <package>` for
uninstalled connectors, so an operator never learns a fix exists.

## Evidence (code map 2026-11-19)

- Discovery (`packages/cli/src/registry.ts`): `resolveAdapterEntry` resolves
  `@pontix/adapter-<id>` from `node_modules` (`source: "installed"`) or falls
  back to the checkout's `adapters/<id>` (`source: "checkout"`). In the
  monorepo the installed copy is a pnpm symlink into the checkout.
- `pontix inspect` (`describeModule`, `packages/cli/src/index.ts`) emits no
  package name, version or source.
- Panel: `GET /api/modules` runs `pontix inspect` via `execFile` (argv, no
  shell); POST routes check session + double-submit CSRF (`csrfOk`); CSP
  `connect-src 'self'`, so registry calls must be server-side; no outbound
  network code today; `loginsInFlight` is a single-flight precedent.
- `pontix serve` imports adapters once at start: an update applies after the MCP
  client restarts the server.
- Docker image bakes the workspace (`read_only: true`): updating means
  rebuilding the image, not an in-place install.

## Scope

- In: versions in `inspect`; server-side npm registry check limited to the
  official `@pontix/adapter-*` names, cached and offline-tolerant; "update
  available" badge; Update button for npm installs only; instructions for
  checkout (`git pull`, `pnpm install`, `pnpm -r build`) and Docker (rebuild);
  "restart your MCP client" notice.
- Out: installing new connectors from a live npm catalog (later), updating
  `@pontix/cli`/core from the panel, community/non-`@pontix` packages.

## Constraints

- The client sends only a module id; package name and target version are
  derived server-side, and the version is validated as semver before it reaches
  an argv. No shell.
- Update route: session + CSRF like the other POST routes, single-flight per
  module, bounded timeout.
- The registry check never blocks the module list (timeout, cache, failure =
  "unknown").
- TDD: off. Runners: `pnpm --filter @pontix/cli test`,
  `pnpm --filter @pontix/panel test`.
- Delivery strategy: `ask-on-risk`; forecast ~800 authored lines (half tests);
  one review slice per task.

## Tasks

- [x] T1 `pontix inspect` reports per module: package name, installed version,
  and install kind (`npm` | `checkout`; a symlink into a workspace counts as
  checkout). Route: delegated direct.
- [x] T2 Panel: server-side registry check (`dist-tags.latest`, cached ~1 h,
  short timeout), `GET` exposure, "update available vX → vY" badge, and the
  per-kind instructions. Route: delegated direct.
- [x] T3 Panel: `POST /api/modules/:id/update` for `npm` installs (npm install
  of the exact latest version in the install root, global installs handled),
  result + restart notice in the UI. Route: delegated direct.
- [x] T4 Live check: badge against the real registry from the checkout; an
  out-of-repo npm install of an older version updated through the panel.

## Acceptance

- The panel shows installed and latest versions for each connector and flags
  newer ones; offline it still lists modules.
- In an npm install, Update moves the adapter to the latest version and the
  panel reflects it; in a checkout or Docker it explains how instead.
- cli and panel tests, typecheck and build pass.

## Progress

- 2026-11-19: code mapped; branch `feat/panel-updates` from `main` (`a05cafc`).

- 2026-11-19: T1-T2 done in one delegated unit (route: delegated direct,
  writer trigger: cli + panel server + web + docs). `inspect` adds `package`,
  `version`, `install` (`npm` only when the entry's real path has a
  `node_modules` segment; the monorepo symlink resolves into `adapters/`, so
  checkout). Separate `GET /api/updates` (`{enabled, container, updates}`) so
  the module list never waits on npm; page draws, then fetches updates.
  Registry: only `@pontix/adapter-*`, abbreviated metadata, 3 s timeout,
  parallel + shared in-flight, cache 1 h ok / 5 min failure, prerelease or bad
  semver latest = null; `PONTIX_PANEL_UPDATE_CHECK=off`. Container detected by
  `/.dockerenv` or `/run/.containerenv` (shows "rebuild the image"). Evidence:
  cli 181 and panel 247 tests passed, both builds ok, `pnpm -r typecheck`
  clean, `inspect` reports `install: "checkout"` for every module here;
  parent spot check: panel 247 passed.

- 2026-11-19: T1-T2 committed as `fce838b`; RDD (base `8410fae`, 834 lines,
  high): 4 lenses, granted, approved and acknowledged. Fixed inline: README
  named only `/.dockerenv`. Open advisories: `/api/updates` fails as a whole
  when `inspect` fails; `npm` install kind untested against a real install
  (T4); duplicated semver regex; env-off path untested; refresh race when the
  list redraws while updates load.

- 2026-11-19: T3 done (route: delegated direct). `POST /api/modules/:id/update`
  (session + CSRF, id only, no body): refuses container, checkout, yarn, no
  update, in-flight (409); runs via `execFile` argv, 180 s: pnpm root →
  `pnpm add`, global npm → `npm install --global`, else `npm install` in the
  install root (CLI `installRoot` from the package real path); 502 with the
  last 20 stderr lines; 200 refreshes modules and clears the registry cache.
  UI: Update button with confirm (shows the command), busy state, result and
  "restart your MCP client". Evidence: cli 184 and panel 264 tests passed,
  builds ok, `pnpm -r typecheck` clean; parent spot check: panel 264 passed.
  Not handled: `npm.cmd` on Windows.

- 2026-11-19: T3 committed as `7646814`; RDD high (4 lenses, granted):
  correction required for one CRITICAL finding (a global install whose
  `npm prefix -g` lookup failed fell back to a local `npm install` in the
  global lib dir, which could prune it). Corrected in `efd16b6`: a local npm
  install runs only where `package.json` exists, otherwise 409
  `install_root_unknown` with the manual commands; test added (panel 265
  passed). Targeted validation (second attempt after a killed transport)
  approved; acknowledged.

- 2026-11-19: T4 partly verified live. Real registry from the checkout:
  duin, gcal, wallapop latest 0.1.0 = installed, no update; mercadona (never
  published) null. Simulated latest 0.2.0 flags every module. Out-of-repo
  install (this branch's core/runtime/cli packed + `@pontix/adapter-duin@0.1.0`
  from npm): `inspect` reports `install: "npm"` and the right `installRoot`;
  `Updater.plan` yields `npm install --no-audit --no-fund
  @pontix/adapter-duin@0.2.0` in that directory. Not yet run: a real update,
  because no newer adapter version exists on npm; the published cli 0.1.0
  predates these inspect fields, so npm users get the feature with the next
  cli release.

- 2026-11-20: T4 done. Real update through the panel against the npm
  registry: scratch install of `@pontix/adapter-wallapop@0.1.0` with
  `@pontix/cli@0.2.0`, badge 0.1.0 -> 0.2.0, Update ran `npm install
  --no-audit --no-fund @pontix/adapter-wallapop@0.2.0` and left 0.2.0
  installed (see wallapop-favorites).

## Next step

Done.
