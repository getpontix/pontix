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
