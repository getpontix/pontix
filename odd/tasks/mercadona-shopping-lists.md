# Mercadona: shopping lists

## Objective
The Mercadona connector lets the AI read the person's shopping lists ("Mis listas") and, when writes are allowed, create a list, add or remove a product, and delete a list.

## Problem
The connector covers the customer, orders, product search and the cart, but not the saved shopping lists that the web shop offers. A person who keeps a "Mensual" list cannot ask the AI to read it or fill it.

## Why
"Nothing done from the console": a recurring list is the natural input for an AI-built cart. Reading it is the main value; the writes let the AI maintain it.

## Upstream contract (captured 2026-12-01, owner's account, web shop via Proxyman)
All under `https://tienda.mercadona.es/api/customers/{customerId}/` with `?lang=es&wh=<wh>`, same auth headers as the cart.
- `GET shopping-lists/` → `{"shopping_lists": []}` (only the empty shape was observed; the entry shape of a non-empty index is UNCONFIRMED — treat as hypothesis, expected `{id, name, products_quantity}` like the detail).
- `POST shopping-lists/` body `{"name": "Mensual"}` → 201 `{"id": "<uuid>"}`.
- `GET shopping-lists/{listId}/` → `{id, name, products_quantity, items: [{product: {id, slug, display_name, packaging, thumbnail, share_url, published, price_instructions: {unit_price, bulk_price, reference_price, reference_format, size_format, ...}, ...}, recommended_quantity, source: "shopping-list", source_code: "SL"}]}`.
- `POST shopping-lists/{listId}/products/` body `{"merca_code": "5024"}` → 201, empty body.
- `DELETE shopping-lists/{listId}/products/{productId}/` → 200, empty body.
- `DELETE shopping-lists/{listId}/` → 200, empty body.
- Not used: `suggested-products/` (404 on an empty list, recommendations otherwise), `search/product-suggestions/` (202).
- Cart lines added from a list carry `sources: ["+SL"]` (cart is out of scope here; `add_to_cart` keeps `+SA`).

## Scope
- `adapters/mercadona`: tools
  - `mercadona_list_shopping_lists` (read-only)
  - `mercadona_get_shopping_list {listId}` (read-only)
  - `mercadona_create_shopping_list {name}` (write) → returns the new list (GET after create)
  - `mercadona_add_to_shopping_list {listId, productId}` (write) → returns the list after the change
  - `mercadona_remove_from_shopping_list {listId, productId}` (write) → returns the list after the change
  - `mercadona_delete_shopping_list {listId}` (write, destructive)
- Mappers/shapes for the list index (hypothesis) and detail (confirmed), fixtures, tests, README table.

Out of scope: moving a list into the cart in one call (the AI can use `add_to_cart`), suggested products, quantities in a list (no write for them was observed).

## Constraints
- Write tools stay off unless allowed with `--allow-writes` / the serve allow-list, same as the cart writes.
- Adapters depend only on `@pontix/core/adapter`; no new dependencies.
- Never place orders or payments. Live writes only with the owner's OK.
- English artifacts.

## Tasks
- [x] T1 — read tools: list index (hypothesis mapper) + list detail (confirmed fixture), tests, README (route: delegated direct, writer trigger: tools + mappers + shapes + fixtures + tests)
- [x] T2 — write tools: create, add product, remove product, delete list; each returns the resulting state; tests; README (route: delegated direct, same writer)
- [x] T3 — live check on the owner's account: read tools; writes only with the owner's OK (route: inline)

## Acceptance criteria
- With the captured detail fixture, `get_shopping_list` returns id, name, count and items with product id, name, packaging, unit price and recommended quantity.
- An empty index returns an empty list; an index entry shape that does not match raises `upstream_changed` naming the keys sent.
- `add_to_shopping_list` sends `{"merca_code": productId}` and returns the list after the change; remove and delete use DELETE on the captured paths.
- Write tools are marked not read-only and are hidden without `--allow-writes`.

## Checks
`pnpm -r build`, `pnpm -r typecheck`, `pnpm --filter @pontix/adapter-mercadona test`, `pnpm --filter @pontix/cli test`.

## TDD
Mode: off (no project/session setting); ordinary functional checks per task. Runner: vitest via `pnpm --filter <pkg> test`.

## Delivery
Forecast ~500 authored lines across T1–T2; strategy `single-pr` (the owner asked for one PR with several items). Branch `feat/connect-followups`, together with the panel background confirmation and the rotation probe note.

## Progress
- 2026-12-01 Upstream contract captured (owner created "Mensual", added 5024, removed it, deleted the list). Document created.
- 2026-12-01 T1 done (route: delegated direct, one writer): `mercadona_list_shopping_lists` + `mercadona_get_shopping_list`, index mapper as hypothesis, detail fixture observed. `pnpm -r build` ok, `pnpm -r typecheck` ok, adapter-mercadona test 85 passed, cli test 300 passed (e2e tool lists updated).
- 2026-12-01 T2 done (route: delegated direct, same writer): create, add, remove and delete shopping list tools; each write returns the resulting list (GET after), empty 201/200 bodies read via `http.request`, write tools marked non-read-only. `pnpm -r build` ok, `pnpm -r typecheck` ok, adapter-mercadona test 99 passed, cli test 300 passed. T1 commit e7a0288.
- 2026-12-01 Native review over cadac7f..2aa58b2 (includes the panel fix 9c53be9): medium, slice_budget_reached, consent granted, one lens (reliability), approved and acknowledged (lineage review-abb05f6ec473184e). Advisory fixed: `create_shopping_list` no longer fails after a successful POST when the read-back fails; it answers with the new id and an empty list, so a retry cannot duplicate it (tests added). Advisories left as follow-ups: non-2xx answers for add/remove/delete are not exercised by tests (the shared http client already rejects them); `BackgroundConfirmations.idle` does not wait for work tracked after it was called. Adapter tests 101 pass, typecheck clean.
- 2026-12-01 Fix commit 3009c4f assessed medium, under_budget (no review due). T3 live read (branch build, `pontix capture mercadona --json`): login ok, list_shopping_lists ok but empty (the owner has no lists, so the index entry shape is still unconfirmed), get_shopping_list skipped (needs input). Pending: a live write round-trip with the owner's OK, which also confirms the index entry shape.
- 2026-12-01 Live round trip on the owner account: the list detail without `x-version` comes flat under `products` (no recommended_quantity), with it wrapped under `items`; the index entry is `{id, name, thumbnail_images, products_quantity}` (confirmed). Mapper now reads both detail shapes (item fields fall back from wrapped to flat), index fixture is observed. `pnpm -r build` ok, `pnpm -r typecheck` ok, adapter-mercadona test 105 passed, cli test 300 passed.
- 2026-12-01 T3 done (owner's OK): live round trip through `pontix serve mercadona --allow-writes=mercadona` on the branch build after f6d4818 — create "Pontix prueba" → index shows it → add 5024 → index count 1 → get (flat `products` shape mapped, recommendedQuantity null) → remove → delete → index empty. Every call ok; the account is left as it was.
