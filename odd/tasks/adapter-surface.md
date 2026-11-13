# Core's adapter surface

## Objective

Stop `@conduit/core` handing an adapter the keys to the credential store. Split
its exports into the surface an adapter receives and the surface only the host
receives, as a subpath export, and check that adapters use the narrow one.

## Problem

Measured on 2026-11-13 from an installed package, outside the checkout:

```
desde @conduit/core:
  SecretStore          REACHABLE
  resolveSecretKey     REACHABLE
  defaultSecretsPath   REACHABLE
  resolveCredentials   REACHABLE
```

An adapter can therefore open the credential store and read **every other
connector's** credentials. `resolveCredentials` freezing its result and the
runtime scrubbing the environment do not stop it, because the adapter does not
need the environment: the store is on disk and core hands over the class that
opens it.

This is not a vulnerability today — all five adapters are the author's own. It
is the premise that stops holding the day a connector arrives from somebody
else, which [[third-party-connectors]] says it will.

## What the measurement also showed, and what it changes

**No adapter uses a single host symbol.** Not one of
`SecretStore`, `resolveSecretKey`, `defaultSecretsPath`, `sameSecret`,
`resolveCredentials`, `CredentialSource` appears anywhere under `adapters/*/src`.

So the boundary already exists in practice; this makes the language aware of
it. Nothing an adapter does today has to change, which is why the split can be
narrow and exact rather than a redesign.

## Design

**A subpath export, `@conduit/core/adapter`.** Chosen over a separate
`@conduit/adapter-api` package: the implementation cost is identical — 42
import sites move either way — and the subpath keeps one package to publish,
version and release. It is also the reversible direction. Splitting into a
package later leaves adapter code untouched if the names line up; merging a
published package back does not.

`moduleResolution` is `NodeNext` throughout, so a subpath carries its own types
without a `typesVersions` shim.

**Excluded from the adapter surface, and nothing else:**

- `secrets.ts` entirely — `SecretStore`, `resolveSecretKey`,
  `defaultSecretsPath`, `sameSecret`.
- `resolveCredentials` and `CredentialSource` from `credentials.ts`. The
  declaration types stay: an adapter's manifest is built from them.

Everything else an adapter can already reach stays reachable. Restricting more
would break working connectors to buy nothing — a `RateLimiter` an adapter
builds for itself does not remove the one the host gates `session.http` with.

**`@conduit/core` itself does not change.** The host keeps importing the full
surface from the package root, so no host package is touched.

## The limit of this, stated plainly

A subpath declares a boundary; it does not enforce one at runtime. An adapter
that wants the store can still `await import("@conduit/core")`, because Node
resolves that through `node_modules` whatever its own manifest says. Static
analysis cannot see a dynamic specifier either.

What this buys is that reaching across stops being ambient and becomes a
deliberate, visible act that the check catches in the ordinary case. Preventing
it outright needs one process per adapter, which is a separate and much larger
piece of work.

## Scope

Authorized: `packages/core/src`, `packages/core/package.json`,
`adapters/*/src`, `packages/cli/src/adapter-contract.ts` and its test,
`docs/adapter-guide.md`, `docs/architecture.md`.

Out of scope: publishing, process isolation, changing any host package, and
removing anything from `@conduit/core`'s own root export.

## Tasks

- [x] **T1 — the surface.** `packages/core/src/adapter-api.ts` re-exporting the
  adapter subset, an `exports` map carrying `.` and `./adapter` with their
  types, and a test proving the subpath resolves the symbols an adapter needs
  and **does not** carry the secret-store ones. Route: inline.
- [x] **T2 — adapters move.** 42 import sites across five packages change from
  `@conduit/core` to `@conduit/core/adapter`. Route: delegated writer (42 sites,
  5 packages).
- [x] **T3 — the check.** `adapter-contract.ts` gains a rule: no file under
  `adapters/*/src` may import the bare `@conduit/core`. Proved by failing.
  Route: inline.
- [x] **T4 — write it down.** The surface and its limit, in
  `docs/adapter-guide.md` beside the dependency rule, and a line in
  `docs/architecture.md`. Route: inline.

## Verification

- `pnpm -r build`
- `pnpm -r test`
- `pnpm -r typecheck` (requires the build first)
- Pack and install outside the checkout, then confirm from the installed
  package that `@conduit/core/adapter` resolves and carries no `SecretStore`.

`pnpm lint` is a no-op in this repository and is not a passing check.

## Acceptance criteria

1. `@conduit/core/adapter` exports what every adapter uses today.
2. It exports no `SecretStore`, `resolveSecretKey`, `defaultSecretsPath`,
   `sameSecret`, `resolveCredentials` or `CredentialSource`.
3. No file under `adapters/*/src` imports the bare `@conduit/core`.
4. The check fails when one does, proven by exercising it.
5. Host packages are unchanged and all 832 tests still pass.

## Delivery

Forecast ~350 authored changed lines: one slice, strategy `ask-on-risk`. The
reviewed boundary is `debb49e`.

## Progress

T1 done: `packages/core/src/adapter-api.ts` plus the `exports` map; 15 tests.
Verified from an installed package outside the checkout:
`@conduit/core/adapter` resolves, exposes none of the five host symbols, the
root still exposes all five, and `defineTool` is the same object through both.

T2 done: all 42 import sites across the five adapters moved to
`@conduit/core/adapter`, tests included. 847 tests pass; build and typecheck
clean. No host package and no manifest was touched.

Reviewed as `review-c15dbfec02beff80` — **high** risk (the assess saw
`adapters/gcal/src/auth.test.ts` and failed toward caution; the only change in
it was the specifier), four lenses, approved and acknowledged.

One non-blocking WARNING, `R3-001` from the reliability lens: the candidate
held only the 42 adapter files, so it could not see core's `exports` map or
entry module, and it asked for evidence that the subpath re-exports the same
module instances rather than a second bundled copy — which would give two
`ConduitError` classes and break every `instanceof` in the delete-event tests.

Answered, and the evidence already existed on both sides:
`packages/core/src/adapter-api.test.ts` pins
`adapterApi.ConduitError === core.ConduitError`, and checking the built output
directly gives the same object for `ConduitError`, `HttpClient`, `AuthSession`,
`RateLimiter`, `defineAdapter`, `applyMapper`, `naiveUtcNow` and `z`, with
`instanceof` holding across the boundary. The build is `tsc`, not a bundler, so
there is no second entry to diverge.

T3 done: `adapter-contract.ts` gained `hostImportLines` and
`adapterSourceFiles`; the check walks every `.ts` under `adapters/*/src`, tests
included. 21 tests in that file; 854 across the repository.

Proved by failing on both forms: a static `from "@conduit/core"` planted in
`adapters/gcal/src/shapes.ts` and a dynamic `await import("@conduit/core")`
appended to `adapters/wallapop/src/session.ts`. Both were named with file and
line; both reverted.

Prose is deliberately not flagged. A comment naming the package is not an
import, and failing a connector over one teaches people to word comments
around the check rather than respect it.

T4 done: `docs/adapter-guide.md` gained
`### Why the import is @conduit/core/adapter and not @conduit/core`, its
existing code example was corrected (it still showed the package root), and the
checklist gained a line. `docs/architecture.md` gained a row in
`## Key decisions`.

## Outcome

All four tasks done. 854 tests pass; `pnpm -r build` and `pnpm -r typecheck`
clean. `pnpm lint` is a no-op here and was not run.

Reviewed as `review-c15dbfec02beff80` — high risk, four lenses, approved and
acknowledged. One non-blocking WARNING (`R3-001`), answered above.

What this did not do, and is written into the code, the commits and the guide
rather than left implied: a subpath declares a boundary, it does not enforce
one. A connector that builds its specifier at runtime still reaches the host
surface. Closing that needs one process per adapter — step 5, not started.
