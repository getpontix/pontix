# @pontix/adapter-wallapop

Reads your own Wallapop account and searches its public listings. Wallapop
publishes no API, so this talks to the endpoints its apps use.

- Source kind: `private_api` — undocumented endpoints, expect breakage.
- Access: read-only, with your own account, rate limited.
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

## Tools

| Tool | Read-only | State |
| --- | --- | --- |
| `wallapop_get_profile` | yes | Works: id, name, email, phone, public page slug, registration instant |
| `wallapop_search_listings` | yes | Works: free text, price range, search centre, `closest` or relevance order, paging; each ad with price, place, reserved, shipping, url and distance |
| `wallapop_get_listing` | yes | Works: one ad in full, with the seller's public id and whether its location is approximated |

The two listing tools return other people's ads, so they declare third-party
data and are left unregistered until the operator opts in, like any connector
tool that carries data about other people.

### Search notes

- `orderBy` defaults to `closest` when `latitude` and `longitude` are given and
  to Wallapop's relevance ranking otherwise. `closest` without coordinates is
  refused.
- `minPriceEur` and `maxPriceEur` are sent as `min_sale_price` and
  `max_sale_price`; Wallapop applies them (confirmed live).
- `distanceKm` is a straight line from your search centre, and Wallapop's own
  coordinates for an ad can be approximate. Use it as a guide.
- A page holds up to 40 ads. `nextPageToken` is an opaque cursor: pass it back as
  `pageToken` for the next page. Ads cut by `limit` are not on the next page, so
  ask for `limit: 40` when you want every ad on the page.
- Search and item detail need no sign-in. They go through a client with no token,
  so reading listings never spends your refresh token.

## Implementation notes

Field names live in `mappers.json`, not in code, so a rename upstream is a data
fix. Every response is parsed into `src/shapes.ts`, so a change fails loudly
instead of returning silent garbage. A tool is only written from a captured request.
The one exception is the three boolean flags
(`reserved`, shipping, `approximated`), which a mapper cannot coerce and the
tools read directly.
