# Integrated OAuth login helper (browser-driven, reusable)

## Objective

Let a person obtain a connector's refresh token by **logging in**, instead of
capturing it by hand with a proxy. One reusable mechanism, driven by the
adapter's declared `oauth` spec, that works for services whose OAuth redirect is
a **custom app scheme** (e.g. `com.wallapop://callback`) — not only the HTTP
loopback the panel already handles. First consumer: migrate Wallapop from a
(non-working) email/password model to this flow.

## Problem / why

Proven on 2026-11-16 (Proxyman, app 1.338.0):
- Wallapop auth is standard Keycloak OIDC (Authorization Code + PKCE), public
  client `ios`, `scope=offline_access` → a refresh token that does not expire.
  No device attestation (unlike Playtomic). See memory
  `adapters/wallapop/auth-feasibility`.
- The refresh grant is open: `grant_type=refresh_token&client_id=ios` with an
  invalid token returns a clean `400 invalid_grant`, no captcha/attestation.
- A self-built authorize request is accepted **only** with
  `redirect_uri=com.wallapop://callback` (HTTP 200); a loopback redirect is
  rejected (HTTP 403). So the panel's existing HTTP-callback OAuth flow cannot
  capture Wallapop's token — the redirect must be the app's custom scheme, which
  a plain browser tab or an HTTP server cannot receive.

The panel already has a generic RFC 6749 + PKCE client
(`packages/panel/src/oauth.ts`) and gcal already declares `oauth`. The gap is
only the **custom-scheme capture**: a browser we control that reads the
provider's `302 Location: com.wallapop://callback?code=…` and exchanges the code.

## Scope

- Reuse the existing PKCE/exchange code; do not rewrite it.
- Add custom-scheme capture via a controlled browser (Playwright), as a **lazy /
  optional** dependency that only the login path pulls — `pontix serve` must not
  carry a browser.
- Migrate the Wallapop adapter to the refresh-token model with one working read
  tool, to prove the whole path end to end.
- Out of scope for now: a panel "Connect" button for custom-scheme services
  (the panel keeps its HTTP-callback flow for gcal-style services); more
  Wallapop tools beyond the first; any change to how `serve` runs.

## Design

### Security boundary preserved
`oauth.ts#authorizationUrl` deliberately forbids the **declaration** from setting
`redirect_uri`, because a declaration crosses the `pontix inspect` boundary and
an attacker-chosen HTTP redirect could exfiltrate an auth code. We keep that: the
new declared `redirectUri` must be a **non-HTTP custom scheme** (validated), and
is used **only** by the driven-browser login path, never by the panel's
HTTP-callback path (which keeps computing its own loopback redirect and keeps
refusing declared ones). A custom scheme caught locally by our browser sends the
code to no network server, so the property the original author protected still
holds.

### `OAuthSpec` extensions (core)
- `clientId?: string` — a **literal** public client id, for app clients that are
  not per-user (Wallapop `ios`). Exactly one of `clientId` / `clientIdField` is
  present; `clientIdField` stays for user-registered clients (gcal).
- `redirectUri?: string` — a fixed **custom-scheme** redirect. Present ⇒ this
  connector is captured by the driven-browser login path. Validated: must parse
  as a URL whose scheme is not `http`/`https`.

### Shared PKCE (core)
Move the pure, panel-agnostic functions from `packages/panel/src/oauth.ts`
(`PendingAuthorizations`, `authorizationUrl`, `exchangeCode`, `checkEndpoints`,
`OAuthDeclarationError`, `OAuthExchangeError`, errors) into `@pontix/core`, typed
against core's `OAuthSpec`. The panel re-exports/imports them (no behaviour
change; the panel HTTP flow is unchanged). `redirectUriFor`, the callback path
and `resultPage` stay panel-only (HTTP-callback specifics).

### Login helper (new, lazy browser)
`pontix login <module>`:
1. Resolve the adapter's `oauth` + stored client creds (reusing `openCredentialStore`).
2. `PendingAuthorizations.begin()` → PKCE; build `authorizationUrl(spec, { clientId, redirectUri, state, challenge })` with the custom-scheme redirect.
3. Launch a headed Chromium (Playwright). The person logs in normally (SMS, captcha — a human in the real page).
4. Capture the provider's redirect by watching responses for a `302` whose
   `Location` starts with the connector's `redirectUri`; parse `code` + `state`;
   verify `state` via `redeem`.
5. `exchangeCode(spec, { clientId, code, verifier, redirectUri })` → refresh
   token; write it to the store under `refreshTokenField`.
Playwright is an **optional** dependency: the `login` subcommand dynamically
imports the helper and, if the browser is absent, prints how to install it.
`pontix serve`/`inspect`/`check`/`capture` never import it.

### Wallapop migration
- Credentials: drop `email`/`password`; add `refreshToken` (secret, required).
  No `clientId`/`clientSecret` fields — client id is the literal `ios`, public.
- `oauth`: authorizationUrl `…/openid-connect/auth`, tokenUrl `…/openid-connect/token`,
  scopes `["openid","offline_access"]`, `clientId:"ios"`,
  `refreshTokenField:"refreshToken"`, `redirectUri:"com.wallapop://callback"`.
- `src/auth.ts`: `createAuthFlow` → `login` POSTs
  `grant_type=refresh_token&client_id=ios&refresh_token=…` → `{ access }`;
  `authorize` = bearer. Mirrors gcal.
- `session.ts`: real `AuthSession` + authenticated `HttpClient`
  (base `https://api.wallapop.com`); `healthcheck` = GET `/api/v3/users/me`.
- One read tool `get_profile` → `/api/v3/users/me` (shape captured 2026-11-16).

## Tasks

- [x] T1 — Core: extend `OAuthSpec` (`clientId`, `redirectUri`) + validation
      (literal-xor-field; redirectUri is a non-http scheme). Unit tests.
      `validateOAuthSpec` in `packages/core/src/oauth.ts`.
- [x] T2 — Core: moved the shared PKCE functions into `packages/core/src/oauth.ts`
      (panel `oauth.ts` re-exports them; keeps `redirectUriFor`/`CALLBACK_PATH`/
      `resultPage`). Panel `/oauth/start` now 404s on a custom-scheme redirect
      (that path is the CLI's) and resolves a literal `clientId` else the stored
      field. All green: core 212, panel 211, cli 155.
      Review follow-up (commit 2): wired `validateOAuthSpec` into the panel
      `/oauth/start` route (it was dead code); tightened the redirect-scheme
      check to refuse `javascript:`/`data:`/`file:`/`ftp:`/`ws(s):` etc., not
      only http(s); added core tests for those schemes and a panel test for the
      custom-scheme 404 guard.
- Deferred to S3 (where a real literal-`clientId` adapter exists): panel tests
  for the literal-`clientId` path in `/oauth/start` and `finishSignIn`; reject
  an empty-string literal `clientId` in `validateOAuthSpec`. (Testing the
  literal path on the gcal fixture is awkward because the JSON override cannot
  unset `clientIdField`; Wallapop's `ios` client exercises it for real.)

- [x] T3 — Login helper + `pontix login <module>` with lazy Playwright.
      Core `performLogin` (packages/core/src/login.ts): validate, PKCE begin,
      authorize URL, injected `capture`, state redeem (LoginStateError on
      mismatch, never exchanges), `exchangeCode`. CLI `runLogin`
      (packages/cli/src/login.ts): resolves oauth+clientId+store, dynamically
      imports `playwright-core` via a NON-LITERAL specifier (no package.json
      dep, nothing resolves/installs it), drives a headed browser, captures the
      custom-scheme redirect off the 302 `Location` or a failed request, writes
      the token (never prints it). Tests inject a fake capture; the real
      `captureWithBrowser` is manual E2E. Green: cli 163 tests.
- [x] T4 — Wallapop migrated: `oauth` (literal `clientId: "ios"`,
      `com.wallapop://callback`), `refreshToken` credential, `src/auth.ts`
      (refresh_token grant → bearer; a 400 becomes `RefreshTokenRefused`
      pointing at `pontix login wallapop`; no `renew`; offline token not written
      back), `session.ts` (two clients — token origin + api — one limiter;
      healthcheck = token() then GET /api/v3/users/me), and a `get_profile`
      tool (users/me → id/name/email/phone/webSlug/registeredAt, epoch→ISO).
      `verifiedAt: 2026-11-16`. The two listing tools stay honest stubs
      (`not_supported`, uncaptured). Adapter tests + a users/me fixture.
- [x] Deferred (S1/S2) done: `resolveClientId(spec, getField)` in core, shared
      by the panel `/oauth/start` + `finishSignIn` and the CLI `runLogin`;
      `validateOAuthSpec` rejects an empty-string literal `clientId`; a CLI test
      drives the literal-`clientId` path (store never consulted).
- [x] T5 — Docs: CLI README `pontix login` section; wallapop README rewritten;
      `docs/connectors.md` wallapop entry; `.env.example`
      `PONTIX_WALLAPOP_REFRESH_TOKEN`.
- [x] T6 — `pnpm build && typecheck && test` green (core 222, cli 171, panel
      211, wallapop passes). End-to-end `pontix login wallapop` →
      `pontix check wallapop` is a MANUAL owner step (needs a browser + the real
      account); not run here.

## Acceptance criteria

- `pontix login wallapop` opens a browser, and after a normal login a refresh
  token is stored; `pontix check wallapop` then succeeds; `get_profile` returns
  the account.
- `@pontix/cli serve` has no Playwright in its dependency graph.
- Panel's existing gcal OAuth flow unchanged; all prior tests green.
- A declared `redirectUri` that is http/https is refused by validation.

## TDD

Not configured; ordinary functional checks via `pnpm test`.

## Delivery

Branch `feat/oauth-login-helper` from `main`. Forecast > 400 authored lines →
chained slices / PRs: S1 = core (T1+T2), S2 = login helper (T3), S3 = Wallapop +
docs (T4+T5). Strategy ask-on-risk. Each slice keeps the repo green.

## Progress

- 2026-11-16: feasibility proven (memory `adapters/wallapop/auth-feasibility`);
  explorer mapped the auth/credential/oauth architecture; branch created; design
  written. Note: `chore/park-playtomic` is a separate branch still pending a PR;
  it does not overlap this work (Playtomic vs Wallapop/core).
- 2026-11-16: end-to-end login PROVEN on the real account. First `pontix login
  wallapop` failed with `custom_validation_error` because Wallapop's realm
  demands an `authContext` on the authorize request. Confirmed the validator
  checks well-formedness, not identity: a fully SYNTHETIC blob (random device
  and session ids) is accepted, and the `offline_access` refresh token reuses
  across checks (realm does not revoke on use). Shipped it as a per-login
  generated blob — `src/auth-context.ts` (`buildAuthContext`), declared via the
  manifest's `extraAuthorizationParams` (no core/CLI change; `authorizationUrl`
  already injects extras), with `ui_locales: es-ES`. Each `pontix login` process
  generates its own device/session, so no shared fingerprint; app-version fields
  are env-overridable. Login → "Signed in." and `check wallapop` → ok:true,
  twice, with the shipped runtime-generated code. Tests: wallapop 27 green.
  Committed `09ab868`; RDD review of the earlier fixed-blob candidate was
  approved + acknowledged.

## Next step

All three slices (S1 core, S2 login helper, S3 Wallapop) are implemented,
reviewed, and now PROVEN end to end on the real account (login + authContext +
token reuse). Remaining:

- PRs to `main`: this branch (`feat/oauth-login-helper`), and the separate
  `chore/park-playtomic` branch.
- Future enhancement (not blocking): the panel "Conectar" button that shells out
  to `pontix login <module>` so no credential is pasted by hand.
- Non-blocking reviewer notes carried forward: a frozen app-version floor is an
  inherent risk of spoofing the app (mitigated by the env override, not
  eliminated); per-install device stability across re-logins was deliberately
  traded for per-login freshness (simpler, no persistence, no shared
  fingerprint).
