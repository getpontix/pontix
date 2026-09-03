# Fixtures

Files named `*.hypothesis.json` are **not recordings**. The captured Bruno
collection this adapter was built from recorded requests but never responses,
so these describe the shape the mappers currently expect — derived from the
endpoint style (Django REST Framework: trailing slashes, `?page=`), not from a
real call.

Replace each one with a real, scrubbed capture as soon as a live call succeeds,
rename it to drop `.hypothesis`, and collapse the candidate key lists in
`../schema.ts` to the names that actually hit. Until then, a mismatch surfaces
as `upstream_changed` naming the keys the upstream really sent.

Scrub before committing: names, addresses, payment details and tokens.
