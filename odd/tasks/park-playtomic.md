# Park the Playtomic connector

## Objective

Remove Playtomic from everything users see as an available connector, and move
its code into `adapters/_parked/` so it can be revived later — without deleting
it. The repository builds, typechecks and tests green afterward.

## Problem / why

On 2026-11-16 a Proxyman capture of the Playtomic app (6.97.0) proved the API
`api.app.playtomic.io` now enforces **Firebase App Check (iOS App Attest)** on
`/v3/auth/login` **and every authenticated endpoint**. A real valid bearer to
`GET /v2/users/me` without the `X-Firebase-AppCheck` header returns
`403 APP_ATTESTATION_REQUIRED`. That token is minted by Apple hardware, bound to
the genuine app + device, and expires ~1h. It cannot be generated off-device, so
the connector cannot authenticate from Pontix. Shipping or advertising it would
be misleading.

## Scope

- Move `adapters/playtomic` → `adapters/_parked/playtomic` (done by git mv).
- Add `adapters/_parked/README.md` explaining the folder and why Playtomic is here.
- Drop Playtomic from the CLI's installed set, the landing (EN + ES), the
  connector inventory, and the CLI README install/example copy.
- Keep the adapter code intact. Keep pure teaching examples in
  `docs/adapter-guide.md`, `docs/architecture.md`, `adapters/_template` as they
  are — they are pedagogy, not a catalog.
- Replace the hero "compose two connectors" vignette (padel → calendar) with a
  truthful one using the connectors that remain: Mercadona delivery → calendar
  (`mercadona_list_orders` → `gcal_create_event`).

## Tasks

- [x] T1 — Move the adapter into `adapters/_parked/playtomic` (git mv).
- [x] T2 — `adapters/_parked/README.md` (what the folder is; Playtomic parked
      2026-11-16 due to App Check; how to revive).
- [x] T3 — `packages/cli/package.json`: playtomic devDependency removed.
- [x] T4 — `adapter-contract.test.ts`: expected list now gcal/mercadona/
      wallapop; count `>=4`.
- [x] T5 — `packages/cli/README.md`: install line + example tool updated.
- [x] T6 — Landing EN + ES: all of (a)–(g). Also `site/styles.css` gained
      `.cards.three` (3-col grid ≥1000px), needed so the grid is not 2 columns.
- [x] T7 — `docs/connectors.md`: playtomic section removed + parked note.
- [x] T8 — `pnpm install`/`build`/`typecheck`/`test` green (147 tests);
      re-certified after the README/.env cleanup below.
- [x] T9 — Extra user-facing cleanup not in the first brief: root `README.md`
      (status, compose example, architecture tree → `adapters/_parked`,
      namespacing example), `.env.example` (playtomic block removed),
      `adapters/gcal/README.md` (private_api example list). Kept pure teaching
      mentions in `_template`, `docs/adapter-guide.md`, `docs/architecture.md`,
      `docs/legal.md`, `adapters/wallapop/src/index.ts`.

## Writer-made test changes (beyond the brief, accepted)

The CLI tests assumed playtomic was installed. The writer adjusted:
`e2e-playtomic.test.ts` moved into `_parked/playtomic/`; `e2e-hub.test.ts`
rewritten without playtomic (coverage of two live modules at once is lost —
acceptable, no second easily-configurable live module remains);
`enabled/inspect/registry.test.ts` fixtures swapped playtomic→gcal. All green.

## Acceptance criteria

- No user-facing surface (panel catalog, landing, connector inventory, CLI
  install/README) presents Playtomic as available.
- `adapters/_parked/playtomic` still holds the full adapter; `adapters/*`
  workspace glob no longer includes it; the CLI no longer depends on it.
- `pnpm build && pnpm typecheck && pnpm test` exit 0.

## TDD

Not configured; ordinary functional checks via `pnpm test`.

## Delivery

Branch `chore/park-playtomic` from `main`, PR to `main`. Strategy ask-on-risk;
forecast ~150 authored lines, mostly HTML and JSON.

## Progress

- 2026-11-16: branch created; T1 done (git mv, 22 tracked files). `duin` on
  disk is untracked local cruft, ignored.
- 2026-11-16: T2–T8 done by one writer; T9 (extra user-facing cleanup) and the
  accepted writer test changes done by the parent. `pnpm build`, `typecheck`
  and `test` green (147 tests). Committed as `b3c7f22`.
- 2026-11-16: native review approved (4 lenses, no blocking findings; advisory
  doc/test notes recorded as follow-ups). Authority acknowledged.

## Next step

PR to `main` (user decision). Advisory follow-ups, non-blocking: tighten the
`_parked` revive instructions, and revisit the `e2e-hub` multi-module coverage
and its gcal-env dependence when a second configurable live module exists.
