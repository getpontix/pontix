# @pontix/adapter-mercadona

Status: **data field names unconfirmed.** The token response's field names are
confirmed from the storefront's web bundle. The data mappers have never met a
response: both fixtures are `*.hypothesis.json` and every field still carries a list of
candidate spellings, because nobody knows which one is real.

One `pontix capture mercadona --env-file <path>` run against a real account
settles it, and `--write` collapses the lists. It reports key names and never a
value, so it is safe to point at your own account.

- Source kind: `private_api` — undocumented endpoints, expect breakage.
- Access: your own account credentials, rate limited. Read-only except the cart and shopping list writes (`mercadona_add_to_cart`, `mercadona_remove_from_cart` and the four `*_shopping_list` writes below), which are off until you allow writes.
- Base URL: `https://tienda.mercadona.es/api`

## Credentials

| Variable | Required | Notes |
| --- | --- | --- |
| `PONTIX_MERCADONA_REFRESH_TOKEN` | yes | Set by signing in with Mercadona in a browser; never typed or pasted. Stays in the credential store, never in the repo |
| `PONTIX_MERCADONA_BASE_URL` | no | **Testing only.** Overrides the API host — which is the host your session is sent to. Leave it unset unless you are pointing the connector at a stub you control. |

There is no email or password. Mercadona's password login sends a reCAPTCHA
token that only a browser can mint, and Pontix never mints one.

## How to connect

Press **Sign in with Mercadona** (**Sign in again with Mercadona** once connected) on Mercadona's card in the panel (or run
`pontix login mercadona`). A Chrome window opens on tienda.mercadona.es: sign in
there yourself, reCAPTCHA included. Pontix reads one field of the sign-in
response (`refresh_token`), stores it, and closes the window. It reads no
cookie, no local storage and nothing else from the page, and it never prints
the value. The login needs Playwright and Chrome; see the
[CLI README](../../packages/cli/README.md).

Extra accounts use the `__NAME` suffix on every variable (`PONTIX_MERCADONA_REFRESH_TOKEN__MARIA`); see the [CLI README](../../packages/cli/README.md#several-accounts-of-one-service).

## Tools

| Tool | Read-only | Cache |
| --- | --- | --- |
| `mercadona_get_customer` | yes | 5 min |
| `mercadona_list_orders` | yes | 2 min |
| `mercadona_search_products` | yes | 5 min |
| `mercadona_get_cart` | yes | none |
| `mercadona_list_shopping_lists` | yes | none |
| `mercadona_get_shopping_list` | yes | none |
| `mercadona_add_to_cart` | **no, writes** | none |
| `mercadona_remove_from_cart` | **no, writes** | none |
| `mercadona_create_shopping_list` | **no, writes** | none |
| `mercadona_add_to_shopping_list` | **no, writes** | none |
| `mercadona_remove_from_shopping_list` | **no, writes** | none |
| `mercadona_delete_shopping_list` | **no, writes** | none |

### Cart

`mercadona_get_cart` reads the cart. `mercadona_add_to_cart` **writes** to it: it
sets one product's line to exactly the quantity given (an absolute amount, so
repeating a call changes nothing more) and creates the line when the product is
not there yet. `mercadona_remove_from_cart` **writes** too: it removes one
product's line entirely, and does nothing (no write is sent) when the product is
not in the cart, so repeating it is harmless. Neither places an order or pays;
checkout is not implemented. Like every write tool they are **not registered**
until the operator allows them, one by one or both together:

```sh
pontix serve mercadona --allow-writes=mercadona_add_to_cart
pontix serve mercadona --allow-writes=mercadona_remove_from_cart
pontix serve mercadona --allow-writes=mercadona_add_to_cart,mercadona_remove_from_cart
```

(`--allow-writes=mercadona` allows both write tools of the connector.) The cart is replaced as a whole upstream, so the tool reads it,
changes one line and sends every line back with its version; if the cart changed
in between (another tab, the app) it reads again and retries once, then reports.
What a stale version is answered with has not been observed yet: the tool treats
409 and 412 as stale.

### Shopping lists

`mercadona_list_shopping_lists` reads the saved lists ("Mis listas") of the
account: id, name and number of products. `mercadona_get_shopping_list` reads
one by id: per product its id, name, packaging, unit price, reference price
(per litre or kilo), the quantity the store suggests and whether it is
available. Neither is cached, because a list changes whenever the person edits
it. Like the cart, they are scoped by customer id and send the account's
warehouse.

Both shapes were confirmed against a live account (2026-12-01). An index entry
is `{ id, name, thumbnail_images, products_quantity }`. The detail comes in two
shapes depending on a request header: with the web's `x-version` the products
are wrapped under `items` (`{ product, recommended_quantity, source }`), without
it they come flat under `products`, with no suggested quantity. The connector
does not send `x-version`, since pinning a web build would be fragile, and the
mapper reads both, so `recommendedQuantity` is `null` in the flat shape. A
detail with neither key raises `upstream_changed` naming the keys that were sent.

Four tools **write** to the lists, and none touches the cart or places an order:

- `mercadona_create_shopping_list` creates an empty list by name and returns it.
  Calling it twice creates two lists, and the request is never repeated
  automatically.
- `mercadona_add_to_shopping_list` adds a product to a list (`{"merca_code": id}`).
- `mercadona_remove_from_shopping_list` removes a product from a list.
- `mercadona_delete_shopping_list` deletes a list with its products, which
  cannot be undone, and returns `{ deleted: true, listId }`.

Add and remove return the list after the change, read back with a second call,
because Mercadona answers those writes with an empty body. Like the cart
writes, they are **not registered** until the operator allows them:

```sh
pontix serve mercadona --allow-writes=mercadona_create_shopping_list,mercadona_add_to_shopping_list
```

(`--allow-writes=mercadona` allows every write tool of the connector.) The
write paths and bodies were captured on 2026-12-01 from the web shop; a product
added from a list reaches the cart tagged `+SL` there, which this connector
does not do: to buy a list, read it and use `mercadona_add_to_cart`.

### Search

`mercadona_search_products` asks `tornillos.mercadona.es/search`, the host the
storefront itself uses, which needs no session. It needs the account's
warehouse (prices and stock are per warehouse), which Mercadona reports in the
`x-customer-wh` header of every signed-in answer; the connector reads it once
per session from the cart response. Hit fields were observed in real traffic
(2026-11-30); the envelope keys are still candidates in `mappers.json`.

## Authentication

`POST /auth/tokens/` with `{ refresh_token }` returns an access token, a customer
id and, when the service rotates it, a new refresh token. Every data path is
scoped by that customer id, so both travel together as the session token. A
rotated refresh token is saved back to the credential store, so a restart
keeps the session.

The field names come from the storefront's web bundle (v10255, 2026-11-26).
There is no expiry and no separate refresh route, so this adapter is the
**reactive** case: `renew` is deliberately absent, and a rejected access token
is recovered by running the same call again.

Mercadona answers a refresh token it no longer accepts with a 400 or a 401.
Both surface as `auth_required` ("Mercadona did not accept the saved session;
sign in again"), never as a service outage. See `docs/architecture.md`.

## Before you trust the output

The collection this adapter was built from recorded **requests but not
responses**. Every data field name in `mappers.json` is
therefore best guesses, tolerant of several naming variants rather than pinned
to one.

That is a deliberate, temporary state, and it fails honestly: a shape that does
not match raises `upstream_changed` listing the keys the upstream actually sent
(keys only — order payloads carry names, addresses and payment details).

To finish the adapter:

1. Run `pontix serve mercadona` and call each tool once.
2. If a call raises `upstream_changed`, the message names the real keys.
3. Record the scrubbed response under `src/__fixtures__/`, drop the
   `.hypothesis` suffix, and collapse the candidate lists in `mappers.json` to
   the names that hit.

## Not implemented on purpose

Checkout, `Change Postal Code` and `Payment Cards` exist
upstream and are write-capable. They stay out; only the cart edits above are
implemented, and it needs `--allow-writes`.

## Upstream API notes

Facts a contributor needs when an endpoint changes. Observed means seen in real
web-shop traffic (2026-11 and 2026-12); the web build's `x-version` was v10255 in
the bundle and v10272 in later traffic. Nothing here is documented by Mercadona.

| Purpose | Request | Notes |
| --- | --- | --- |
| Token | `POST tienda.mercadona.es/api/auth/tokens/` `{ refresh_token }` | Returns access token, customer id and a new refresh token. Password login adds a reCAPTCHA token and is not usable server side |
| Customer | `GET /api/customers/{id}/` | Also the healthcheck |
| Orders | `GET /api/customers/{id}/orders/` | Paged (`next` is a full URL). Shape is still a hypothesis |
| Cart read | `GET /api/customers/{id}/cart/` | `{ id, version, lines: [{ quantity, sources, version, product }], open_order_id, summary: { total }, products_count }`. `quantity` is a float |
| Cart write | `PUT /api/customers/{id}/cart/?lang=es&wh=<wh>` | See below |
| Lists | `GET`, `POST /api/customers/{id}/shopping-lists/` (+ `?lang=es&wh=<wh>`) | `POST { name }` answers 201 `{ id }` |
| List detail | `GET .../shopping-lists/{listId}/` | Shape depends on `x-version`, see the Shopping lists section |
| List add | `POST .../shopping-lists/{listId}/products/` `{ "merca_code": "<id>" }` | 201, empty body |
| List remove | `DELETE .../shopping-lists/{listId}/products/{productId}/` | 200, empty body |
| List delete | `DELETE .../shopping-lists/{listId}/` | 200, empty body |
| Search | `POST tornillos.mercadona.es/search` `{ query, wh, lang }` | No auth, no cookies, CORS `*`. About 450 KB for a common word |

- **Headers.** Bearer token, `accept` and `content-type` were enough for every
  call here, including the writes. The web also sends `x-version`,
  `x-customer-device-id`, page-load ids and cookies; none was needed (observed).
  Search is sent with `origin: https://tienda.mercadona.es`.
- **Warehouse.** A numeric string such as `<wh>` (not a code like `mad1`). Every
  signed-in `/api` answer carries `x-customer-wh` and `x-customer-pc`; the web
  appends `?lang=es&wh=<wh>` to its calls. Search prices and stock are per warehouse.
- **Cart write.** The body is the whole cart: `{ id, version, lines: [{ quantity,
  version?, product_id, sources: ["+SA"] }] }`. Existing lines keep their `version`,
  a new line has none, and removing a line means leaving it out (an emptied cart
  is `{ id, lines: [] }`). The answer is the full cart with the next `version`.
  `+SA` marks a line added from search and `+SL` one added from a list.
  Bulk products step by `min_bunch_amount` / `increment_bunch_amount`
  (unconfirmed for writes).
- **Search hit** (observed): `id` (string), `ean`, `slug`, `display_name`,
  `packaging`, `published`, `thumbnail`, `share_url`, `categories`, `is_bulk`,
  `is_variable_weight`, `unavailable_from`, `limit`, and `price_instructions`
  `{ unit_price, bulk_price, reference_price, reference_format, unit_name,
  unit_size, size_format, total_units, is_pack, selling_method, min_bunch_amount,
  increment_bunch_amount, price_decreased, previous_unit_price }`, plus heavy
  `details`, `photos`, `translations` and `nutrition_information` that the
  connector drops. The storefront also has an Algolia fallback (public search-only
  key in the bundle); it was never seen called.
- **Refresh token rotation** (probed 2026-12): every exchange returns a new
  refresh token, but the old one is not revoked. Reusing an already-exchanged
  token still returned 200, so two processes holding the same token do not race.
  Revisit if a refresh starts answering 400/401 right after another process rotated.
- **Sign-in capture.** The browser login watches `POST /api/auth/tokens/` and
  keeps only `refresh_token`.
- **Unconfirmed.** The answer to a stale cart `version` (the connector treats 409
  and 412 as stale); the order list shape; `suggested-products/` (404 on an empty
  list) and `search/product-suggestions/` (202) exist but are not used.
