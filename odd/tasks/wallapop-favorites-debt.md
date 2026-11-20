# wallapop-favorites-debt

## Objective

Close the advisories the native review raised on `wallapop-favorites`
(see `odd/tasks/wallapop-favorites.md`, Progress, 2026-11-19 RDD entry).

## Scope

- `packages/core/src/http.test.ts` (tests only unless a test proves a bug)
- `adapters/wallapop/src` favourites list and its tests, README
- `.github/workflows/release.yml` (comment only)

Out of scope: multi-page fetching, npm publishing settings, release.

## Checklist

- [x] T1 core: tests for a lost answer on a PUT, not repeated by default and repeated with `safeToRepeat: true`
- [x] T2 wallapop: validate `data` is an array; map each raw row on its own so nothing is joined by index
- [x] T3 wallapop: pagination signal. The capture's `meta` carries only `search_enabled`, no next-page field, so document "first page only" and test it
- [x] T4 release.yml: comment on why `$(echo $adapters)` is used

## Acceptance

- Each task is one Conventional Commit with its tests and docs.
- `pnpm --filter @pontix/core test`, `pnpm --filter @pontix/adapter-wallapop test`, `pnpm -r typecheck`, `pnpm -r build` pass.
- No secrets; fixtures stay scrubbed.

## Route

Delegated direct, one writer. TDD mode: not enabled (ordinary functional checks); runner: vitest.

## Progress

- 2026-11-20: branch `fix/wallapop-favorites-debt` created from main.
- 2026-11-20: T1 done: 4 tests (network error and timeout, default vs `safeToRepeat: true`); core 227 tests green. `http.ts` behaved as documented, no change. Route: inline (one test file, already understood).
- 2026-11-20: T2 done: `toFavoriteList` throws `upstream_changed` when `data` is not an array and maps each raw row with `favoriteItem` (image and shipping read from the same row, no index join). 8 new tests; wallapop 120 green. The `favoriteResults` mapper in `mappers.json` is now unused by code; left in place.
- 2026-11-20: T3 done: fixture `meta` is `{search_enabled: true}`, no next-page token or count, so no `hasMore`/`next` is exposed; tool description (en, es) and README now say first page only; 2 tests; wallapop 122 green.
- 2026-11-20: T4 done: comment in release.yml explaining `$(echo $adapters)` (comment only).
