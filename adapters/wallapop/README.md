# @pontix/adapter-wallapop

Reads your own Wallapop account, searches its public listings and manages its favourites. Wallapop
publishes no API, so this talks to the endpoints its apps use.

- Source kind: `private_api` — undocumented endpoints, expect breakage.
- Access: reads by default, with your own account, rate limited. Adding and removing
  favourites are writes and register only with `--allow-writes`.
- Field names confirmed 2026-11-16 against one real account (the token response
  and `GET /api/v3/users/me`), and 2026-11-18 for search and item detail.

## Sign in

```bash
pontix login wallapop
```

This opens a browser, you sign in to Wallapop as usual, and the refresh token is
stored in your credential store. It needs `playwright-core` and Google Chrome;
see the [CLI README](../../packages/cli/README.md). Wallapop uses Keycloak OIDC
(Authorization Code + PKCE) for the app's public client `ios`, and the
`offline_access` scope makes the refresh token non-expiring, so you sign in once.
Access tokens last about five minutes and are refreshed automatically.

If Wallapop refuses the token (for example after signing out of the app), the
connector says so; run `pontix login wallapop` again.

## Credentials

| Variable | Required | Notes |
| --- | --- | --- |
| `PONTIX_WALLAPOP_REFRESH_TOKEN` | yes | Written by `pontix login wallapop`; stays in your store or environment, never in the repo |

There is no client id or secret to set: the client id is the app's public `ios`.

A second account uses the same name with a suffix, `PONTIX_WALLAPOP_REFRESH_TOKEN__WORK`, or `pontix login wallapop --account work`; see the [CLI README](../../packages/cli/README.md#several-accounts-of-one-service).

## Tools

| Tool | Read-only | State |
| --- | --- | --- |
| `wallapop_get_profile` | yes | Works: id, name, email, phone, public page slug, registration instant |
| `wallapop_search_listings` | yes | Works: free text, price range, search centre, `closest` or relevance order, paging; each ad with price, city, region, reserved, shipping, url and distance; no seller id, postal code or coordinates |
| `wallapop_get_listing` | yes | Works: one ad in full (price, city, region, shipping, characteristics, url); no seller id, postal code or coordinates |
| `wallapop_list_favorites` | yes | Works: your saved ads, newest first, **first page only** (the response carries no next-page marker, so a long list may be cut off): id, title, price, seller id and name, first photo, shipping, url (captured 2026-11-19) |
| `wallapop_add_favorite` | **no** | Works: saves one ad by id (`PUT /api/v3/items/{id}/favorite`, `{"favorited":true}`, 204); registers only with `--allow-writes` |
| `wallapop_remove_favorite` | **no** | Works: removes one ad by id (same call, `{"favorited":false}`); registers only with `--allow-writes` |

The listing tools, favourites included, return other people's ads, so they declare third-party
data and are left unregistered until the operator opts in, like any connector
tool that carries data about other people.

### Search notes

- `orderBy` defaults to `closest` when `latitude` and `longitude` are given and
  to Wallapop's relevance ranking otherwise. `closest` without coordinates is
  refused.
- `minPriceEur` and `maxPriceEur` are sent as `min_sale_price` and
  `max_sale_price`; Wallapop applies them (confirmed live).
- `distanceKm` is a straight line from your search centre, rounded to 0.1 km, and
  Wallapop's own coordinates for an ad can be approximate. Use it as a guide.
  The ad's coordinates are used only for this calculation and are never returned.
  `get_listing` takes no search centre, so it has no distance.
- Data minimization: titles and descriptions have phone numbers and emails
  replaced by `[redacted]` before they reach the model. Redaction is best effort
  (Spanish nine-digit numbers and email addresses), not a guarantee.
- A page holds up to 40 ads. `nextPageToken` is an opaque cursor: pass it back as
  `pageToken` for the next page. Ads cut by `limit` are not on the next page, so
  ask for `limit: 40` when you want every ad on the page.
- Search and item detail need no sign-in. They go through a client with no token,
  so reading listings never spends your refresh token.

## Implementation notes

Field names live in `mappers.json`, not in code, so a rename upstream is a data
fix. Every response is parsed into `src/shapes.ts`, so a change fails loudly
instead of returning silent garbage. A tool is only written from a captured request.
The one exception is the boolean flags
(`reserved`, shipping), which a mapper cannot coerce and the
tools read directly.

## Upstream API notes

Captured from the web app and the iOS app (2026-11-16 to 2026-11-19). Nothing
here is documented by Wallapop.

| Purpose | Request | Notes |
| --- | --- | --- |
| Authorize | `accounts.wallapop.com/realms/wallapop-internal/protocol/openid-connect/auth` | Keycloak, Authorization Code + PKCE, client `ios`, scopes `openid offline_access`. Accepted only with `redirect_uri=com.wallapop://callback`; a loopback redirect is refused (403). Also needs an `authContext` parameter, see below |
| Token | `POST .../openid-connect/token`, form `grant_type=refresh_token&client_id=ios&refresh_token=...` | Returns an access token (about 5 minutes). A dead token answers `400 invalid_grant`, with no captcha or attestation |
| Profile | `GET api.wallapop.com/api/v3/users/me` | Bearer. Also the healthcheck |
| Search | `GET /api/v3/search/section` | Anonymous works |
| Item | `GET /api/v3/items/{id}` | Anonymous works |
| Favourites | `GET /api/v3/user/items/favorited?query=&order_by=newest` | Bearer. `{ data: [item...], meta: { search_enabled } }`; no next-page marker was seen |
| Favourite | `PUT /api/v3/items/{id}/favorite` `{ "favorited": true \| false }` | Bearer. 204, no body. The same call adds and removes |

- **`authContext`.** The realm refuses an authorize request without it
  (`custom_validation_error`). The check is on well-formedness, not identity: a
  synthetic blob with random device and session ids is accepted, so the connector
  generates one per login. The app-version fields in it are a frozen floor and are
  the likeliest thing to go stale.
- **Refresh token.** With `offline_access` it does not expire, and the realm does
  not revoke it on use (a stored token was reused across checks). The token
  response may still carry a rotated one, which the connector saves.
- **Anonymous reads** send `accept`, `x-deviceos: 0`, `origin` and `referer` of
  `https://es.wallapop.com`. They never spend the refresh token.
- **Search query** (observed): `keywords`, `latitude`, `longitude`, `order_by`
  (`most_relevance` or `closest`), `search_country=ES`,
  `search_section=organic_search_results`, `section_type=keyword_search`,
  `source=search_box`; `min_sale_price` and `max_sale_price` (euros) filter on the
  server. Response `{ data: { section: { items[] } }, meta: { next_page } }`;
  `next_page` is an opaque cursor that only works with the same query. The last
  page's shape (no `next_page`) is assumed, not observed. `closest` mixes in loose
  keyword matches.
- **Search item keys**: `id`, `user_id`, `title`, `description`, `category_id`,
  `price { amount, currency }`, `images[]`, `location { latitude, longitude,
  postal_code, city, region, region2, country_code }`, `reserved { flag }`,
  `shipping { item_is_shippable, user_allows_shipping }`, `web_slug`,
  `created_at`, `modified_at`, `has_warranty`, `is_refurbished`.
- **Item detail**: `title { original }`, `description { original }` (may be
  absent), `price { cash { amount, currency } }`, `location` (with an
  `approximated` flag), `shipping`, `user`, `share_url`, `slug`,
  `characteristics`, `counters`, `modified_date`.
- **Favourite item** rows carry `id`, `title`, `description`, `user_id`,
  `category_id`, `slug`, `images`, `price { amount, currency }`, `shipping`,
  `has_warranty`, `is_top_profile`, `is_refurbished` and a nested `user`
  `{ id, user_name, image, slug, average_score, total_reviews }`.
- **Unconfirmed.** A reserved listing was never seen live. Favourite lists
  (`/api/v3/favorite-lists`) and saved searches exist upstream and are not used.
