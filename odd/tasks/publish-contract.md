# Publish contract: versions and pins

## Objective

Give every package a version that can express compatibility, and make the
workspace protocol emit a range instead of an exact pin, before anything is
published. Add a check so neither can quietly regress.

## Problem

Measured on 2026-11-13 by packing `adapters/gcal` with core at `0.1.0`:

| In the repository | What `pnpm pack` publishes |
| --- | --- |
| `workspace:*` | `"0.1.0"` — an exact pin |
| `workspace:^` | `"^0.1.0"` — a range |

All eight manifests that depend on a sibling use `workspace:*` today, so every
published package would demand one exact version of `@conduit/core`.

**An exact pin reintroduces the hazard this repository just closed.** Publish a
core bugfix, publish a connector against it, and an operator holding an older
CLI installs **two copies of `@conduit/core`** — which is two copies of zod,
which is every `instanceof` across the boundary failing. That is precisely what
`packages/core/src/zod.test.ts` exists to catch, one level up.

**And `0.0.0` cannot express a range at all.** Under semver the caret pins
exactly when major and minor are both zero: `^0.0.0` resolves to `0.0.0` and
nothing else. So `workspace:^` alone would not help while every package sits at
`0.0.0`; the version has to move first.

Honest limit on the evidence: the table above was packed and read. The
duplicate install itself was **not** reproduced — that needs a registry serving
two core versions and there is none. That npm nests a second copy when two
exact requirements conflict is known npm behaviour, not a measurement taken
here.

## Why now

Both changes are free only before publishing. Afterwards they fix nothing for
anyone who already installed against the exact pin.

## Design

**`workspace:^` in `dependencies`, everywhere, `packages/panel` included.** A
rule without exceptions is one a check can state in a line.

**`devDependencies` keep `workspace:*`.** They are never published, so the
protocol there reaches no consumer, and `*` is the honest thing for a developer
dependency: always the copy in this checkout.

**`0.1.0` for every package, in lockstep.** Independent versions are a thing to
earn once there is something to be compatible with; today lockstep is simply
what is true.

**`private: true` on `adapters/wallapop`**, the one adapter missing it. It is
also the emptiest — `docs/connectors.md:150` records that no request was ever
captured for it — so it is the last thing that should be publishable by
accident. Removing the flag stays a deliberate act, per adapter, on the day
something is published.

## Scope

Authorized: every `package.json` under `packages/` and `adapters/`,
`pnpm-lock.yaml`, and one new check plus its test under `packages/cli/src`.

Out of scope: publishing anything, removing any `private: true`, deleting
`adapters/duin`, and the process boundary.

## Tasks

- [x] **T1 — manifests.** Version `0.1.0` everywhere; `dependencies` on a
  sibling become `workspace:^`; `private: true` added to `adapters/wallapop`.
  Re-run `pnpm install` so the lockfile matches. Route: inline — mechanical
  edits to already-understood files, no research and no open design question.
- [x] **T2 — the check.** `packages/cli/src/publish-contract.ts` plus its test:
  a sibling dependency must use `workspace:^`, no package may sit at a version
  the caret cannot range over, and `devDependencies` are exempt. Proved by
  failing, not only by passing. Route: inline.
- [x] **T3 — write it down.** The pin rule and the `0.0.0` trap, in
  `docs/architecture.md` beside the resolution rules that already live there.
  Route: inline.

## Verification

- `pnpm -r build`
- `pnpm -r test`
- `pnpm -r typecheck` (requires the build first)
- Pack and install into an empty directory outside the checkout, and confirm
  the published manifest carries `^0.1.0`.

`pnpm lint` is a no-op in this repository and is not a passing check.

## Acceptance criteria

1. No `dependencies` entry anywhere uses `workspace:*`.
2. No package is at `0.0.0`.
3. `adapters/wallapop` declares `private: true`.
4. A packed adapter's manifest carries `"@conduit/core": "^0.1.0"`.
5. The check fails when a manifest regresses, proven by exercising it.
6. All 800 existing tests still pass.

## Delivery

Forecast ~250 authored changed lines excluding the lockfile, under the ~400
budget: one slice, strategy `ask-on-risk`.

## Progress

T1 done: every package at `0.1.0`, every sibling `dependencies` entry on
`workspace:^`, `private: true` added to `adapters/wallapop`. 800 tests pass,
build clean. Packed and installed into an empty directory: the published
manifests carry `"@conduit/core": "^0.1.0"` and `npm ls` shows one core,
deduped across all four packages.

T2 done: `packages/cli/src/publish-contract.ts` plus its test. 32 tests; CLI
suite 116 → 148.

Proved by failing on both rules: `workspace:*` put back into
`adapters/mercadona/package.json` and `0.1.0` reverted to `0.0.0` in
`packages/mcp-runtime/package.json`. Each named its file and what the regression
would cost. Both reverted.

One test reads `pnpm-workspace.yaml` and fails if it ever declares a directory
the hardcoded globs do not cover, so that duplication cannot drift in silence.

T3 done: `docs/architecture.md` gained `### Versions and what a published
manifest pins`, next to the resolution rules it belongs with, plus a row in
`## Key decisions`.

## Outcome

All three tasks done. 832 tests pass; `pnpm -r build` and `pnpm -r typecheck`
clean. `pnpm lint` is a no-op here and was not run.

Reviewed as `review-f2cd351edd26bdf4` (medium, reliability lens, 18 files, 701
lines) — approved and acknowledged, authority burned. The slice budget was what
triggered it, as forecast.

Still open, deliberately: `adapters/duin` is stale build output with no source,
and nothing is published — removing a `private: true` stays a deliberate act
per adapter.
