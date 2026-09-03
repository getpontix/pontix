# Fixtures

Files named `*.hypothesis.json` are **not recordings**. The captured Bruno
collection recorded requests but never responses — its own README says the
matches route "needs validation against a real account response" — so these
describe the shape the mappers currently expect, not what the service sent.

Replace each with a real, scrubbed capture once a live call succeeds, drop the
`.hypothesis` suffix, and collapse the candidate key lists in `../schema.ts` to
the names that hit. Until then a mismatch raises `upstream_changed` naming the
keys the upstream really sent.

Scrub before committing: names, emails, venue addresses and tokens.
