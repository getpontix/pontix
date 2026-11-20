# Wallapop: favourites

## Objective

List, add and remove the signed-in account's Wallapop favourites through MCP,
and ship it as `@pontix/adapter-wallapop@0.2.0` (the first adapter update, used
to prove the panel's Update button end to end).

## Problem and why

The connector can search and read listings but cannot act on them; saving a
listing to favourites is the natural next step after a search.

## Evidence (Proxyman capture 2026-11-19, es.wallapop.com, Brave)

- Add: `PUT https://api.wallapop.com/api/v3/items/{itemId}/favorite`, JSON body
  `{"favorited":true}` → 204, no body.
- Remove: same URL and method, body `{"favorited":false}` → 204.
- List: `GET https://api.wallapop.com/api/v3/user/items/favorited?query=&order_by=newest`
  → 200 `{"data":[item…], "meta":{"search_enabled":true}}`; items carry id,
  title, description, user_id, category_id, slug, images, price
  `{amount,currency}`, shipping, has_warranty, is_top_profile, is_refurbished,
  user `{id,user_name,image,slug,average_score,total_reviews}`. No pagination
  marker seen with 3 favourites.
- Same bearer `authorization` the existing session sends; no extra headers
  beyond what the session already adds.

## Scope

- In: `wallapop_list_favorites` (read), `wallapop_add_favorite` and
  `wallapop_remove_favorite` (writes, `readOnly: false`, only with
  `--allow-writes`), session PUT support, scrubbed fixture, docs, version bump
  to 0.2.0.
- Out: favourite lists (`/api/v3/favorite-lists`), saved searches, pagination
  beyond the first page.

## Constraints

- Adapter contract: only `@pontix/core/adapter`; no new dependencies.
- Fixtures scrubbed of personal data (user names, ids of real people).
- TDD: off. Runner: `pnpm --filter @pontix/adapter-wallapop test`.
- Delivery: `ask-on-risk`; forecast ~350 authored lines.

## Tasks

- [x] T1 Session PUT + the three tools, tests, fixture, README/description.
  Route: delegated direct (writer trigger: session + 3 tools + tests).
- [x] T2 Live check through the built tools (add, list shows it, remove).
- [x] T3 Bump `@pontix/adapter-wallapop` to 0.2.0; release via the workflow.
- [x] T4 Panel update end to end: npm-installed scratch setup with wallapop
  0.1.0, the panel flags 0.2.0 and Update upgrades it (closes panel-updates T4).

## Acceptance

- The two write tools register only with `--allow-writes[=wallapop]`.
- Live: add then list shows the item; remove then list does not.
- Adapter tests, typecheck and build pass.

## Progress

- 2026-11-19: endpoints captured; branch `feat/wallapop-favorites` from `main`
  (`5d7ac5a`).

- 2026-11-19: T1 done as `321faae` (route: delegated direct, writer trigger:
  3 tools + helper + tests). Session needed no change; core `HttpClient` gained
  `PUT` (not repeated by default; the favourite tools pass `safeToRepeat`
  because the flag is idempotent). `itemId` must match `^[a-z0-9]{6,24}$`.
  Fixture scrubbed (2 items, fake ids/names/text/images). 19 files, +477/-7
  (over the ~350 forecast: tests, fixture, docs). Evidence: wallapop 113 tests,
  `pnpm -r test` all green (core 223), `pnpm -r typecheck` clean, build ok.
  Consequence: adapter 0.2.0 needs core with `PUT`, so T3 releases
  `@pontix/core` 0.1.1 too (additive, inside `^0.1.0`).

- 2026-11-19: RDD on `5d7ac5a..4f2d07e` (medium, `slice_budget_reached`):
  granted, one lens (reliability), approved and acknowledged. Advisories (not
  blocking): no core test drives a lost answer on PUT with/without
  `safeToRepeat`; `toFavoriteList` joins mapped and raw items by index; the
  idempotency claim for remove is untested.

- 2026-11-19: T2 live through the built tools on the real account: before 3
  favourites without the item; add → 4 with it; remove → 3 without it.

- 2026-11-19: T3 versions bumped in `f9ef237` (core 0.1.1, adapter-wallapop
  0.2.0; packed peer range `^0.1.1`; lockfile unchanged). Note: at runtime the
  adapter also works on core 0.1.0 (an unknown method falls back to not
  repeating, and the tools pass `safeToRepeat`). Pending: merge, push and the
  release workflow (needs Trusted Publishing on npm).

- 2026-11-19: release trust (user chose Trusted Publishing over a scope-wide
  token, to keep anyone from publishing with a leaked token). npm facts
  checked in its docs: trust is per package, the package must exist first, a
  new configuration expires after 2 days without a publish, listing needs 2FA,
  `npm trust` needs npm >= 11.15.0, OIDC keeps working with "disallow tokens".
  `scripts/npm-trust.sh` (`pnpm release:trust`): only packages about to ship;
  placeholder `0.0.0-bootstrap.0` (tag `bootstrap`) for packages not on npm;
  only a real E404 counts as absent, any other npm error stops the script;
  failed trusts reported with exit 1. Workflow discovers adapters; an adapter
  or the cli failing to publish no longer blocks the rest (core/runtime still
  stop the run). Commits `8349f24`, `d47793b`, `28572e0`; RDD high on each
  (4 lenses, granted, approved, acknowledged); the second and third commits
  fix warnings the reviews raised (placeholder on a network error, `exit`
  swallowed inside `$(...)`). Evidence: dry runs plan core, cli, wallapop
  only; a simulated ECONNRESET stops with exit 1; macOS bash 3.2 ok.

- 2026-11-20: T3 released by the workflow through Trusted Publishing (no
  token): `@pontix/core` 0.1.1, `@pontix/cli` 0.2.0,
  `@pontix/adapter-wallapop` 0.2.0, all `latest` on npm.

- 2026-11-20: T4 end to end. Scratch npm project with
  `@pontix/adapter-wallapop@0.1.0` and `@pontix/cli@0.2.0` from npm; panel
  from the checkout pointed at it with `PONTIX_CLI`. `/api/updates` flagged
  wallapop 0.1.0 -> 0.2.0; the user pressed Update in Modules. Panel log:
  `update wallapop 0.1.0 -> 0.2.0: ok`; `npm ls` shows 0.2.0 and package.json
  `^0.2.0`. Closes panel-updates T4.

## Next step

Done. Pending outside this feature: set npm Publishing access to "Require
two-factor authentication and disallow tokens" on core, cli and
adapter-wallapop; enable `--allow-writes=wallapop` in the MCP config if the
favourite write tools are wanted there; review advisories above stay as debt.

- 2026-11-20: the review advisories (PUT lost-answer tests, index join in `toFavoriteList`, first-page signal) are handled in `odd/tasks/wallapop-favorites-debt.md`.
