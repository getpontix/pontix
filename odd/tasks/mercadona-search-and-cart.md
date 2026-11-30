# Mercadona search and cart

## Objective
The Mercadona connector lets the AI search products for the person's own warehouse, read their cart, and add a product to it, so a shopping list can become a cart without the person typing each item.

## Problem
The connector only reads (`get_customer`, `list_orders`). There is no way to find a product or to touch the cart.

## Evidence (web bundle v10255, read 2026-11-30; not yet exercised live)
- Search: primary `POST https://tornillos.mercadona.es/search {query, wh, lang, facets?}` with no auth; fallback Algolia app `7UZJKL1DJ0`, public search-only key shipped in the bundle, index `products_prod_<wh>_<lang>`.
- Warehouse: the web client keeps `{warehouse, postalCode}` in cookie `__mo_da`; the server answers `x-customer-wh` / `x-customer-pc` headers.
- Cart: `GET /api/customers/{id}/cart/`; `PUT` the same path with `{id, version?, lines:[{id?, quantity, version?, product_id, sources}]}` — a full replace of lines. Add from search uses `sources: ["SA"]`; bulk products step by `min_bunch_amount` / `increment_bunch_amount`.
- Client headers include `x-version: v10255`; the adapter today sends only `accept` + bearer.

## Observed traffic (Proxyman, owner's browser, 2026-11-30, web x-version v10272)
- Search: `POST https://tornillos.mercadona.es/search` body `{"query":"leche","wh":"4045","lang":"es"}`, no auth, no cookies; response `Access-Control-Allow-Origin: *`; ~450 KB uncompressed for "leche". Algolia was not called. Hit fields seen: `id` (string), `ean`, `slug`, `display_name`, `packaging`, `published`, `thumbnail`, `share_url`, `categories` (nested), `is_bulk`, `is_variable_weight`, `unavailable_from`, `limit`, `price_instructions {unit_price, bulk_price, reference_price, reference_format, unit_name, unit_size, size_format, total_units, is_pack, selling_method, min_bunch_amount, increment_bunch_amount, price_decreased, previous_unit_price}`, plus heavy `details`, `photos`, `translations`, `nutrition_information` to drop.
- Warehouse: a numeric string (`4045`), not `mad1`. Every authenticated `/api` response carries `x-customer-wh` and `x-customer-pc`; `HttpClient.request` returns the `Response`, so the header is readable. The web also appends `?lang=es&wh=<wh>` to `/api` calls.
- Cart read: `GET /api/customers/{id}/cart/` → `{id, version, lines:[{quantity (float), sources, version, product:{id, display_name, packaging, thumbnail, share_url, categories, price_instructions, ...}}], open_order_id, summary:{total}, products_count}`.
- Cart write: `PUT /api/customers/{id}/cart/?lang=es&wh=<wh>` body `{id, version, lines:[{quantity, version?, product_id, sources:["+SA"]}]}` — the full line list; existing lines keep their `version`, a new line has none; removing a line means leaving it out (an emptied cart was sent as `{id, lines: []}`). The answer is the full cart with the next `version`. Request carried `authorization`, `x-version`, `x-customer-device-id`, tab/page-load ids, cookies; which of these the server requires is unproven until the adapter calls it.
- Not observed: the answer to a stale `version`.

## Scope
- T0 — confirm the real traffic: capture search, cart read and an add/remove from the owner's own browser session (Proxyman), to settle the warehouse source, required headers, response shapes and the stale-version answer.
- T1 — `search_products` (read-only): query + optional limit; returns id, name, packaging, unit price, price per unit of measure, bulk flag, thumbnail.
- T2 — `get_cart` (read-only): lines (product id, name, quantity, price) and total.
- T3 — `add_to_cart` (write, `readOnly: false`): productId + quantity (absolute target quantity for that line, so a repeat is harmless); GET cart, rebuild all lines, PUT with the current version; a stale version re-reads once, then reports.

## Constraints
- Writes stay off unless the operator allows them (`--allow-writes`), as for every write tool.
- Adapters import only `@pontix/core/adapter`: plain HTTP, no search SDK.
- Field names are data in `mappers.json`; shapes in code; fixtures labelled as hypotheses until confirmed.
- Never bypass reCAPTCHA or other protections; no checkout or payment.
- English artifacts; Spanish descriptions neutral.

## Tasks
- [x] T0 — capture real traffic (route: inline, owner-driven via Proxyman)
- [x] T1 — search_products (route: delegated direct)
- [x] T2 — get_cart (route: delegated direct)
- [x] T3 — add_to_cart (route: delegated direct)
- [x] T4 — remove_from_cart (route: delegated direct; commit 1069cff). Added 2026-11-30 at the owner's request after a live add they wanted undone.

## Acceptance criteria
- Searching "leche" returns products of the owner's warehouse with prices.
- `get_cart` matches what tienda.mercadona.es shows.
- `add_to_cart` with writes allowed changes the cart as seen on the web; without `--allow-writes` the tool is not registered.

## Checks
- `pnpm --filter @pontix/adapter-mercadona test`
- `pnpm -r typecheck`
- live: `pontix capture mercadona --json` (read-only tools) and one owner-approved add.

## TDD
Mode: off (no project/session setting); ordinary functional checks per task. Runner: vitest via `pnpm --filter <pkg> test`.

## Delivery
Forecast ~600 authored lines across T1–T3; strategy `ask-on-risk`. Branch `feat/mercadona-search-and-cart`, stacked on `feat/mercadona-browser-login`.

## Progress
- 2026-11-30: plan written; bundle mapped by an exploration worker.
- 2026-11-30 T0 done: owner searched, added, changed quantity and removed in the browser under Proxyman; findings in "Observed traffic". System proxy switched back off afterwards.
- 2026-11-30 T1 done (route: delegated direct): `mercadona_search_products` + session warehouse helper (`x-customer-wh`, cached, retried after failure) + `flag` mapper coercion in core. Checks: adapter-mercadona test 49 pass; `pnpm -r typecheck` clean; core test 340 pass; cli test 294 pass / 3 fail, the same 3 that fail on the base branch (e2e-accounts, two e2e credential tests; environmental, owner's stored credentials). Commit: see git log.
- 2026-11-30 T2 done (route: delegated direct): `mercadona_get_cart` (uncached) with `cart`/`cartLine` mappers, `src/cart.ts` shared with T3, observed-shape fixture. Checks: adapter-mercadona test 54 pass; `pnpm -r typecheck` clean; cli test 294 pass / 3 fail (same 3 as base).
- 2026-11-30 T3 done (route: delegated direct): `mercadona_add_to_cart` (readOnly false; absolute set; GET, rebuild all lines, PUT with `safeToRepeat`; one re-read + retry on 409/412). No `x-version` or other extra header added: unproven, left for the live check. Checks: adapter-mercadona test 65 pass; `pnpm -r typecheck` clean; cli test 294 pass / 3 fail (same 3 as base).
- 2026-11-30 parent fixes: `fff3da5` capture skips a tool whose input has required fields (reported `needsInput`), instead of crashing the whole run on `search_products`; `4a3e9fb` e2e children get an isolated HOME (the MCP transport passes HOME through, and a real store wins over env, so a connected owner account broke 3 e2e tests). Checks: cli 298/298, `pnpm -r typecheck` clean.
- 2026-11-30 live (read-only, owner account): `pontix capture mercadona --json` → login ok, get_customer ok, list_orders ok, get_cart ok (cart fields id/version/total/products_count confirmed), search_products skipped (needs input). `mercadona_search_products {query:"leche", limit:3}` through `pontix serve` returned real products with unit and per-litre prices for warehouse from `x-customer-wh`. Pending: live `add_to_cart` (needs the owner's OK; modifies the real cart).
- 2026-11-30 live write (owner approved): `mercadona_add_to_cart {productId:"10379", quantity:1}` under `--allow-writes=mercadona_add_to_cart` → cart version 2, 1 line, 5.76 EUR; repeated → version 3, quantity still 1 (absolute set confirmed). Bearer + accept + content-type were enough; no `x-version` needed. Without the flag the tool is absent ("Tool mercadona_add_to_cart not found"). Stale-version answer still unobserved.
- 2026-11-30 T4 done (route: delegated direct): `mercadona_remove_from_cart` (readOnly false; leaves the line out of the full list; product absent -> no PUT, current cart returned; one retry on 409/412). Shared read -> rebuild -> PUT -> retry path extracted to `writeCart` in `cart.ts`, add_to_cart behaviour unchanged. Checks: adapter-mercadona test 72 pass; `pnpm -r typecheck` clean; `pnpm -r build` ok; cli test 298/298. Live remove not yet run (needs the owner's OK).
- 2026-11-30 T4 live (owner asked to remove the ice cream): `mercadona_remove_from_cart {productId:"64000"}` through the running server → cart empty (0 lines, 0 EUR); repeated → unchanged, no error. Serve agent now allows `duin,wallapop,mercadona_add_to_cart,mercadona_remove_from_cart` (a plist change needs bootout/bootstrap; kickstart keeps the old arguments).
