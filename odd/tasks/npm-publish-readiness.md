# npm publish readiness

## Objective

Every package that will go to npm under `@pontix` can be published as-is,
shows a complete npm page, and installs for a user the way the README says.
Nothing is published by this work.

## Problem / why

A read-only audit on 2026-11-15 (`pnpm pack` of all nine packages plus an
end-to-end install from the tarballs) found the install path sound — one copy
of core and zod, `pontix inspect` discovers gcal and playtomic — but nothing
publishable: no `publishConfig.access`, no repository/homepage/bugs/description
metadata, every adapter `private`, Wallapop without a `files` field (it would
ship sources and tests), and the root still named `conduit-mcp`.

## Scope

- Publish set decided by the owner: `@pontix/core`, `@pontix/mcp-runtime`,
  `@pontix/cli`, `@pontix/adapter-gcal`, `@pontix/adapter-playtomic`.
- Stay private: `@pontix/panel`, `@pontix/adapter-template`,
  `@pontix/adapter-mercadona` and `@pontix/adapter-wallapop` (the owner is
  finishing both connectors).
- Out of scope: publishing, npm 2FA, provenance, CI publish job, live catalog.

## Tasks

- [x] T1 — Manifests: `publishConfig.access: public`, `repository` (with
      `directory`), `homepage`, `bugs`, `description`, `keywords`, `engines`
      on every package; drop `private` from gcal and playtomic only; add
      `files` to wallapop; rename the root package to `pontix`. Route:
      delegated direct (writer trigger: ten manifests).
- [x] T2 — READMEs for `packages/core`, `packages/mcp-runtime` and
      `packages/cli`, so their npm pages are not empty. Route: same writer,
      separate commit.

## Acceptance criteria

- `pnpm pack` of each published package: packed manifest carries all the
  metadata above, no `private`, entry files present, no tests/fixtures/env.
- End-to-end install from the five tarballs still discovers gcal and playtomic
  with one copy of `@pontix/core`.
- `pnpm build && pnpm typecheck && pnpm test` green.

## TDD

Not configured; ordinary functional checks (vitest via `pnpm test`).

## Delivery

Branch `chore/npm-publish-readiness` from `main`, pull request to `main`.
Strategy ask-on-risk; forecast ~250 lines, mostly JSON and Markdown.

## Progress

- 2026-11-15: document created after the readiness audit.
- T1 and T2 done (delegated writer), committed apart. Writer verification:
  `pnpm build`, `pnpm typecheck`, `pnpm test` exit 0 (core 171, mcp-runtime
  76, cli 155, gcal 133, playtomic 55, mercadona 32, panel 241); packed
  manifests of the five published packages carry every field and no
  `private`; README in each tarball; wallapop tarball has no `src/` or tests;
  end-to-end install of the five tarballs: `pontix inspect` lists gcal and
  playtomic, one `@pontix/core` and one `zod`. Parent spot check: private
  flags per manifest, and the mcp-runtime README example against
  `serveAdapters` and `ServeOptions.allowWrites`.

## Next step

Merge, then decide the first publish: npm 2FA, and whether to publish from
the owner's machine or from CI with provenance.
