# Landing page

## Objective

A public landing page that explains what Pontix is, who it is for, how it
works and how to start, good-looking enough to be the project's front door.

## Problem / why

The only explanation of Pontix today is the README, which is written for
someone already in the repository. A person arriving from a link needs the
idea in ten seconds, the trust story (your credentials, your machine) in
thirty, and a way to start in a minute.

## Scope

- Static site in `site/`: plain HTML and CSS, no build step, no framework, no
  third-party requests (fonts and scripts included), so it can be served as-is
  from the operator's VPS later.
- Reuses the mark from `packages/panel/src/brand.ts` (bridge from a square to
  a circle) and the panel's palette.
- Content drawn from `README.md` and `docs/` (positioning, architecture,
  connectors, legal). Claims must match the software that exists: status is
  early, two connectors confirmed against real accounts.
- English copy first, then a Spanish version (T3, requested by the owner).
- Local preview only. Domain and deployment are out of scope.

## Constraints

- Works at phone width with no horizontal scroll; dark and light both legible.
- No tracking, no external CDN, no cookies.
- Accessible: semantic landmarks, alt text, contrast, keyboard focus visible.

## Tasks

- [x] T1 — Site: `site/index.html`, `site/styles.css`, `site/logo.svg`
      (copy of `docs/logo.svg`). Sections: hero, the problem, how it works,
      connectors, privacy and trust, quick start, how it compares, contribute,
      footer with licence. Route: delegated direct (writer trigger: 2+
      non-trivial files; preparation trigger: reads README and docs).
- [x] T2 — Guard and preview: a test that `site/logo.svg` matches
      `docs/logo.svg`, and a documented one-line local preview command.
      Route: inline (one mechanical test).
- [x] T3 — Spanish version (requested 2026-11-15): `site/es/index.html`
      sharing `site/styles.css` and `site/logo.svg`, neutral professional
      Spanish, a language switcher on both pages, `hreflang` alternates, no
      JavaScript. Route: delegated direct (writer trigger: a full-page
      translation plus edits to the English page).

- [x] T4 — Free software, no commercial licence (owner decision
      2026-11-15): keep AGPL-3.0-only; drop the commercial/dual licence and
      the CLA; contributions use the DCO (`Signed-off-by`). Files:
      `LICENSING.md`, `CLA.md` (removed), `README.md` licence and
      contributing text, `CONTRIBUTING.md`. Why: the catalog's value is its
      breadth of community connectors and a CLA is the best-known deterrent
      to contributing; AGPL §13 already keeps hosted forks open; selling a
      licence to code built on undocumented APIs adds legal exposure for
      revenue that does not exist yet. Route: delegated direct.
- [x] T5 — Landing repositioned (owner feedback 2026-11-15): explain what
      Pontix is and how it works, and invite people to write connectors.
      Remove per-connector proven/unproven status and the commercial
      licence; say free software, free forever. Both `site/index.html` and
      `site/es/index.html`. Route: delegated direct, same writer as T4,
      committed separately.

## Acceptance criteria

- Opening `site/index.html` locally renders the full page with no network.
- Every factual claim traces to README or docs.
- Logo copy cannot drift from the source (test).

## Checks

- Panel test suite (`pnpm --filter @pontix/panel test`) still green.
- No external URLs loaded by the page (`rg 'src="http|href="http.*\.css'`).

## TDD

Mode: not configured for this project; ordinary functional checks. Runner:
vitest via `pnpm test`.

## Delivery

Branch `feat/landing-page`, cut from `feat/google-calendar-connector` (the
rename and the mark live there and are not on main yet). Strategy:
ask-on-risk. Forecast ~450 authored lines, mostly markup and CSS.

## Progress

- 2026-11-15: document created.
- T1 done in `f5ed5c2` (delegated writer). Writer report: page renders in
  headless Chrome at 1280px; no horizontal scroll at 360px; light theme not
  rendered, contrast by token design only. Open points: no repository URL
  exists, so links are relative to the checkout and will break when `site/`
  is deployed alone; README rule 1 says one write tool while docs list two
  (`gcal_create_event`, `gcal_delete_event`); the Playtomic example in the
  terminal block is labelled illustrative.
- T2 done: landing logo test in `packages/panel/src/page.test.ts`, preview
  command in `site/README.md`.
- Domain `pontix.dev` bought through Cloudflare by the owner, 2026-11-15.
- Review of the range from `02404b8` (13 files, 1058 lines, reliability
  lens) approved and acknowledged. Follow-ups, non-blocking: (1) WARNING the
  landing's links to repo files climb out of `site/` and break when it is
  deployed alone — needs the public repository URL; (2) the inline mark in
  the landing header/footer is not held to `brand.ts` by a test; (3) the
  favicon HEAD branch is untested.
- T3 done (delegated writer): `site/es/index.html`, EN·ES switcher without
  JavaScript, hreflang alternates. Verified inline: both pages measure
  scrollWidth 360 = clientWidth 360 in headless Chrome; only code tokens
  inside scrolling `<pre>` blocks overflow, as intended.

- T4 done (delegated writer): CLA removed, LICENSING/README/CONTRIBUTING on
  AGPL + DCO; the paid offerings section in LICENSING (commercial licence,
  drift feed, support) was removed with it.
- T5 done (delegated writer): landing explains what Pontix is and how it
  works, connectors shown as community examples with no status, contribute
  is the main call to action, footer says free software, free forever.
  Verified 360px no horizontal scroll on both pages. Open: Wallapop is a
  stub but shown without a caveat beyond a pointer to docs/connectors.md.

- Review of `ddd079d..9dd3f4c` approved and acknowledged. Fixed in `867bdef`:
  switcher links to files (works from disk), hreflang absolute on
  https://pontix.dev/, test for the language pair. Open, needs owner
  decision: the landing shows Wallapop (a stub, no working tools) and
  Mercadona (field names unconfirmed) with no caveat, which advertises tools
  that do not work yet.

- Owner decision 2026-11-15: keep Wallapop and Mercadona on the landing as
  they are; the owner will finish both connectors. The gateway comparison was
  removed from the landing in `9c36305` (kept in docs/positioning.md).

- 2026-11-15: history scrubbed of real co-player names with git filter-repo;
  every commit hash changed. Hashes in these task documents were rewritten
  from `.git/filter-repo/commit-map` and all resolve. Repo created private at
  github.com/angeltonio/pontix; main fast-forwarded to the stack tip.
- Landing links now point at GitHub blob URLs; star and fork buttons added
  (`f15ae5d`).

## Next step

Fix the repo links once the public repository URL is known, then deploy to
the owner's VPS on `pontix.dev`.
