# Mercadona browser login

## Objective
A person connects Mercadona from the panel by signing in on tienda.mercadona.es in a real browser once; Pontix then keeps the session alive with the refresh token, with no email/password fields and no terminal.

## Problem
Live test 2026-11-26: `POST /api/auth/tokens/ {username, password}` answers `400 {"errors":[{"detail":"No valid credentials found","code":"invalid"}]}` for valid credentials. The web bundle (tienda.mercadona.es, v10255) shows why: the login form sends `{username, password, recaptcha_token}` with a reCAPTCHA Enterprise token minted in the browser. A server cannot produce that token, and Pontix will not try to bypass it.

The panel also mislabelled the failure as "the service did not respond": the adapter assumed wrong credentials arrive as 401, Mercadona uses 400.

## Evidence (web bundle)
- Login: `pt.post("/auth/tokens/", {body: JSON.stringify({username, password, recaptcha_token})})`.
- Refresh: `Xt.post("/auth/tokens/", {body: JSON.stringify({refresh_token})})` — no reCAPTCHA.
- Response mapping: `{uuid: e.customer_id, token: e.access_token, refreshToken: e.refresh_token}`.

## Scope
- T1 — adapter: authenticate with a stored `refreshToken` (credential `setBy: "login"`), renewing via `POST /auth/tokens/ {refresh_token}` and persisting the rotated refresh token through `persistCredential`. Email/password credentials removed. Mapper `token` gains `refresh` (`refresh_token`) and collapses `access`/`customerId` to the observed names. A rejected refresh → `auth_required` ("sign in again"); a 400 on login is never reported as `upstream_unavailable`.
- T2 — browser sign-in: the CLI's existing Playwright browser login gains a mode where the adapter declares, as data, a start URL and the response to watch (`POST …/api/auth/tokens/`) plus the JSON field to keep (`refresh_token`); the person signs in normally (reCAPTCHA included) and Pontix stores the captured value. The panel's existing sign-in/connect button drives it; no new terminal step.
- T3 — live check with the owner's account: connect from the panel, Test connection, field-name confirmation.

## Constraints
- Never automate or bypass reCAPTCHA; the person signs in themselves in a visible browser.
- The captured response is read only for the declared field; nothing else from the page is stored or logged.
- English artifacts; i18n Spanish neutral/professional.

## Tasks
- [x] T1 — refresh-token auth in the adapter (route: delegated direct; commit 55e127e)
- [x] T2 — browser sign-in that captures a response field (route: delegated direct; commit cf11710)
- [x] T3 — live check (route: inline, owner-driven)

## Acceptance criteria
- Mercadona's panel card offers sign-in with the browser and no email/password inputs.
- After signing in, Test connection passes and the field-name confirmation runs.
- A restart keeps the session (refresh token stored, rotated on use).

## Checks
- `pnpm --filter @pontix/adapter-mercadona test`
- `pnpm --filter @pontix/cli test`
- `pnpm --filter @pontix/panel test`
- `pnpm -r typecheck`

## TDD
Mode: off (no project/session setting); ordinary functional checks per task. Runner: vitest via `pnpm --filter <pkg> test`.

## Progress
- 2026-11-26: plan written on branch `feat/mercadona-browser-login` (stacked on `feat/field-names-confirmed-from-panel`).
- 2026-11-26 T1 done (55e127e). Credential `refreshToken` (setBy login, env PONTIX_MERCADONA_REFRESH_TOKEN) replaces email/password; `login` posts `{refresh_token}` to `/auth/tokens/`, single-flight, rotated token saved via `persistCredential` (wallapop pattern); 400/401 -> `SessionRefused` (`auth_required`). `token` mapper collapsed to confirmed names plus `refresh`. Checks observed: adapter 35 tests, core 316, cli 275 (after `pnpm -r build`; e2e runs the built dist), panel 404, `pnpm -r typecheck` clean.
- 2026-11-26 T2 done (cf11710). Core: `Adapter.browserLogin` (`BrowserLoginSpec`: `startUrl` + `capture {method, path, field, into}`), `validateBrowserLoginSpec` and `matchesBrowserLoginResponse` (same origin, exact path, 2xx). CLI: `pontix login` runs it through the existing interactive-login store path (so `--account`, `--io=json`, env-shadow refusal, all-or-nothing apply); `captureFieldWithBrowser` only listens to responses. `inspect` reports `interactiveLogin: true` for it, which is all the panel needs: Mercadona is login-only with the Connect button. Checks observed: adapter 36, core 338, cli 297, panel 406 tests, `pnpm -r typecheck` clean (after `pnpm -r build`). Gap: the panel's Connect flow does not auto-run the field-name confirmation; it still runs on Test the connection, as before.
- 2026-11-26: native review over 51dd63b..277e5ee — consent granted, four lenses, approved and acknowledged (lineage review-22d722aa9700313d). Advisory to watch in T3: if Mercadona rotates refresh tokens and invalidates the old one, two processes (serve + a panel check) holding the same token, or a retried refresh, can spend it and force a new sign-in (auth.ts:95-104). Also: abort during browser launch (login.ts:613-630).
- 2026-11-30 T3 done. Owner connected Mercadona from the panel via browser sign-in; a later `pontix check mercadona` from a separate process exited 0 (`ok: true`), so the stored refresh token survived the panel's earlier use. `confirmations.json` holds `mercadona: {at: 2026-11-30, account: personal, ok: true}`. Open follow-ups: relabel Connect as browser sign-in; auto-run field-name confirmation after Connect; refresh-rotation race between concurrent processes.
- 2026-12-01 Refresh-rotation race closed as not a defect. Live probe on the owner's account: Mercadona rotates the refresh token on every exchange (store rewritten by `pontix check`), but does not revoke the old one — reusing an already-exchanged token returned 200 with an access token, and the newer token still exchanged fine afterwards. Two processes spending the same token therefore both succeed; no lock or re-read is needed. Revisit only if a refresh starts answering 400/401 right after another process rotated.
