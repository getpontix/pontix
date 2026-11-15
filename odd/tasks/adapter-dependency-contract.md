# Adapter dependency contract

## Objective

Make an adapter depend on `@conduit/core` and nothing else, and add a check
that fails when one declares anything more. Today the rule that adapters stay
inside core's surface holds only because one person wrote all five.

## Problem

conduit is meant to accept connectors written by third parties. An adapter is
arbitrary code loaded into the operator's process, beside every other adapter's
credentials, and `packages/core/src/credentials.ts` scrubbing `process.env` is
discipline rather than a sandbox.

Measured on 2026-11-12, every adapter already behaves: zero raw `fetch`, zero
`process.env` reads, response parsing expressed as `mappers.json` data. The one
thing the contract never constrained is **dependencies**.

That gap is not theoretical. A clean install of the packed connector on
2026-11-13 reported:

```
Severity: high
Zod can exhaust memory while validating oversized constrained collections
No fix available
node_modules/zod  →  @conduit/adapter-gcal
```

A third party does not need to write `fetch` in their adapter. They only need
to declare a dependency that does. Constraining imports without constraining
dependencies constrains nothing.

## Why now, and why strict

Nothing is published: every package is `0.0.0` and every adapter but
`wallapop` is `private: true`. The contract is still free to tighten.

**The rule only moves one way.** Tightening later breaks everyone who already
installed a plugin; loosening later breaks nobody. So the strict version is the
one that costs least to be wrong about.

It is close to free today: `zod` is the only non-core dependency any adapter
declares, and core already declares `zod` itself.

## Design

**Core re-exports `z` as a value.** `packages/core/src/adapter.ts:1` imports it
as `import type { z } from "zod"` today, so zod is currently a types-only
dependency of core and becomes a real runtime one. That is intended.

**One zod instance, pinned by a test.** Two copies of zod in a tree make
`instanceof` checks fail across the boundary, which is the kind of defect that
surfaces as an unrelated schema "not working". The test asserts the `z` core
re-exports is the same object the dependency exports, so a second copy is a
failing test rather than a mystery.

**The check lives in `packages/cli`.** That is the package that already
resolves adapters (`src/registry.ts`) and already has tests that walk the
workspace. Core must not learn about adapters to police them.

Known limitation, deliberately out of scope: this check validates the adapters
in this workspace. It says nothing about a third party's installed package.
Reporting that is a separate feature, noted in `## Next step`.

## Scope

Authorized: `packages/core/src`, `adapters/*/src`, `adapters/*/package.json`,
`packages/cli/src`, `docs/adapter-guide.md`.

Out of scope: publishing anything, the `private: true` flags, the `0.0.0`
version pinning, deleting `adapters/duin`, and any process or WASM boundary.

## Tasks

- [x] **T1 — core re-exports `z`.** Add the re-export to `packages/core` and a
  test pinning that it is the same object as zod's own, so a duplicated copy
  fails loudly. Route: inline (one small file plus its test).
- [x] **T2 — adapters import `z` from core.** 17 import sites across
  `gcal`, `mercadona`, `playtomic`, `wallapop` and `_template`; drop `zod`
  from each `package.json`. `_template` matters most: it is what a third party
  copies. Route: delegated writer (5 packages, 22 files).
- [x] **T3 — the check.** A test in `packages/cli` reading every
  `adapters/*/package.json` and failing when `dependencies` holds anything but
  `@conduit/core`. It must tolerate a directory with no `package.json`
  (`adapters/duin` is exactly that) rather than crash. Route: **inline**, not the
  delegated writer this document first planned — two small files, fully
  specified, and the parent already held every fact needed to write them, so
  the handoff would have cost more than it saved.
- [x] **T4 — write the rule down.** A section in `docs/adapter-guide.md`
  stating the contract, why it is strict, and what to do when a connector
  genuinely needs a library. Route: inline.

## Verification

- `pnpm -r build`
- `pnpm -r test`
- `pnpm -r typecheck` (requires the build first)

`pnpm lint` is a no-op in this repository and is not a passing check.

## Acceptance criteria

1. No `adapters/*/package.json` declares a dependency other than `@conduit/core`.
2. No file under `adapters/*/src` imports `zod` directly.
3. The check fails when a dependency is added back, proven by exercising it.
4. Every existing test still passes; no adapter changes behaviour.

## Delivery

Forecast ~300 authored changed lines, under the ~400 budget: one slice,
strategy `ask-on-risk`. TDD: not configured in this repository; ordinary
functional checks per task.

## Progress

T1 done (`c3e3e68`): core re-exports `z`; 3 tests pin the single-instance rule.

T2 done: 17 import sites moved to `@conduit/core`, `zod` dropped from all five
adapter manifests, lockfile regenerated. 786 tests pass, build and typecheck
clean. Reviewed as `review-95a0622bac472c40` (medium, reliability lens),
approved and acknowledged.

The reviewer left one non-blocking WARNING: adapter behaviour holds only if
core re-exports the same zod major, and core was outside that candidate. That
is precisely what `packages/core/src/zod.test.ts` pins in T1 — the contract is
proved, just in the commit before.

## Next step

After this: report an installed third-party adapter's declared dependencies in
`conduit inspect`, so an operator can see the contract being honoured by a
package they did not write.

T3 done: `packages/cli/src/adapter-contract.ts` states the rule and
`adapter-contract.test.ts` runs it over every adapter in the checkout,
`_template` included. 14 tests; CLI suite 102 → 116.

The check was proved to fail, not just to pass: `zod` was put back into
`adapters/playtomic/package.json`, the check reported
`adapters/playtomic/package.json declares zod`, and the manifest was reverted.

T4 done: `docs/adapter-guide.md` gained `### What an adapter may depend on`,
placed inside the scaffold section because that is where somebody reaches for a
library, plus a checklist line. It states the rule, why constraining imports
alone constrains nothing, the single-zod requirement, that `devDependencies`
are not judged, and what to do when a connector genuinely needs something.

## Outcome

All four tasks done. 800 tests pass (`core` 155, `cli` 116, `panel` 231,
`mcp-runtime` 76, `gcal` 133, `playtomic` 55, `mercadona` 32, `wallapop` 1,
`_template` 1); `pnpm -r build` and `pnpm -r typecheck` clean. `pnpm lint` is a
no-op in this repository and was not run.

Still open, deliberately: `adapters/wallapop/package.json` has no
`private: true` while every other adapter does; `adapters/duin` is stale build
output with no source; the `0.0.0` exact-pin versioning question; and nothing
is published.
