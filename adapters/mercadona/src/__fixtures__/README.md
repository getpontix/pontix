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

## Observed fixtures

`*.observed.json` files are the opposite: their **shape** was seen in real
traffic (Proxyman, the owner's own browser session, 2026-11-30), then rebuilt
with synthetic values: no customer id, address or token. Product data such as
"Leche entera Hacendado" is public catalog. The heavy parts the adapter drops
(`details`, `photos`, `translations`, `nutrition_information`) are kept as
empty stubs, to show that dropping them is deliberate.

The envelope keys that are **not** confirmed by that traffic are listed in
`../../mappers.json` as candidates, and a fixture that depends on one says so
in its test.

## Shopping lists

`shopping-list-detail.observed.json` is a list detail (`GET shopping-lists/{id}/`)
with the products wrapped under `items`, as the web shop sends it (with its
`x-version` header). `shopping-list-detail-products.observed.json` is the same
list as the API answers without that header: the products flat under
`products`. `shopping-lists.observed.json` is the index. All observed
2026-12-01, with synthetic list ids and the product's `categories` stubbed out.
