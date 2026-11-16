# @pontix/adapter-wallapop

Reads your own Wallapop account. Wallapop publishes no API, so this talks to the
endpoints its mobile app uses.

- Source kind: `private_api` — undocumented endpoints, expect breakage.
- Access: read-only, with your own account, rate limited.
- Field names confirmed 2026-11-16 against one real account (the token response
  and `GET /api/v3/users/me`).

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
| `wallapop_search_listings` | yes | Stub, answers `not_supported` |
| `wallapop_get_listing` | yes | Stub, answers `not_supported` |

## Implementation notes

Field names live in `mappers.json`, not in code, so a rename upstream is a data
fix. Every response is parsed into `src/shapes.ts`, so a change fails loudly
instead of returning silent garbage. The listing tools need a captured request
before they can be written.
