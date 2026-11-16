# Panel "Connect" button for custom-scheme OAuth connectors

## Objective

Let the operator sign a connector in **from the panel**, with no credential
pasted by hand, for connectors whose OAuth redirect is a custom app scheme (e.g.
Wallapop's `com.wallapop://callback`). The panel button triggers
`pontix login <module>` on the panel host, which opens a browser; the captured
refresh token is stored in the same credential the manual field writes.

## Problem / why

The panel already renders a "Sign in with …" button whenever a connector
declares `oauth` (`web/views/modules.ts`), but its `/oauth/start` route returns
`404 no_oauth` for a **custom-scheme** redirect (server.ts:381-386) — that path
is the HTTP callback flow (gcal). So for Wallapop the button is shown but does
nothing. The browser login exists only as the CLI `pontix login`. This closes
that gap by wiring the button, for custom-scheme connectors only, to the CLI
login the panel already knows how to spawn (it spawns `inspect`/`check` the same
way).

Design decision (settled with the owner): the **manifest is the definition** of
how a connector logs in — `oauth` (+ its redirect kind) declares "browser login
available"; `credentials.fields` declares "manual / env available". No new
`login`-mode field is added (it would duplicate that and need syncing). The
three paths all fill the same credential, and the operator picks:
1. environment variable / env file (panel already detects env presence),
2. manual paste in the panel (stored encrypted),
3. the browser button (stored encrypted).
A connector with no `oauth` simply shows no button — manual/env only. Playtomic
is out of both paths (device attestation, parked); a no-web connector (e.g. duin
if it has none) uses manual/env, like mercadona.

## Scope

- New panel endpoint that spawns `pontix login <id>` for a custom-scheme
  connector and reports success/failure, reusing the existing CLI-spawn helper
  and auth/CSRF guards.
- Client: branch the connect button on `oauth.redirectUri` — custom scheme →
  the new login endpoint; HTTP callback (gcal) → the existing `/oauth/start`
  flow, unchanged. Keep the manual credential field visible as the fallback.
- Blocking model: the POST blocks until the CLI login exits, with a generous
  timeout (5 min), since the login is interactive (SMS). Simplest model that
  fits the panel (it has no job/polling infra), correct for a local tool.
- Out of scope: any async job/SSE/polling infra; a remote-panel browser (the
  browser opens on the panel host — local-first); changes to the gcal HTTP flow;
  any new adapter manifest field.

## Design

### Server — `packages/panel/src/server.ts`
New route `POST /api/modules/<id>/login`, declared **after** the signed-in gate
(server.ts:262), following the `/check` + `/oauth/start` pattern:
- CSRF: `if (auth !== undefined && !csrfOk(cookie, header)) return 403 csrf_check_failed`.
- Require a store: `if (options.secrets === undefined) return 501` (mirrors
  `/oauth/start`; the login persists a credential).
- Resolve the module (as `/oauth/start` does): `404 not_found` if unknown;
  `404 no_oauth` if `module.oauth === undefined`.
- Custom-scheme only: `if (module.oauth.redirectUri === undefined) return 404`
  with a distinct code (e.g. `use_http_oauth`) — the HTTP path is `/oauth/start`
  (inverse of server.ts:383).
- Spawn via a new `modules.ts` helper and `send(200, result)` with the verdict
  either way (like `/check`).

### CLI spawn — `packages/panel/src/modules.ts`
New `loginModule(id, sources): Promise<LoginResult>`:
- `run(sources.cli, ["login", id], { timeout: 300_000 })` (execFile, inherits
  the panel process env so the secret key reaches the CLI, exactly like
  `checkModule`).
- Success (exit 0) → `{ ok: true }`. Failure (throws) → `{ ok: false, message }`
  from the error's `stdout`/`stderr` (the CLI prints its failure line to
  stdout), trimmed; generic message if empty.
- `LoginResult = { ok: true } | { ok: false; message: string }`.
- The 300 s timeout is interactive-login-sized and commented as such.

### Client — `web/views/modules.ts`, `web/main.ts`, `web/api.ts`
- `modules.ts`: when `module.oauth.redirectUri !== undefined`, render a
  `data-login="<id>"` button ("Sign in with <name>") + the existing
  `data-signin-note` span; otherwise keep the existing `data-signin` button.
  Keep the credential inputs; add a light hint near the custom-scheme button
  that a token can also be pasted manually.
- `main.ts`: `[data-login]` → `login(id)` — set the note to an "opening browser,
  complete it there" status, POST, on `{ ok: true }` reload modules (+ check) and
  show success, on `{ ok: false }` show the message; handle network error. Reuse
  the connect path's note display.
- `api.ts`: `loginModule(id, token)` → POST `/api/modules/<id>/login` with the
  CSRF header; returns `{ ok, message? }` (mirror `checkModule`).

### UI language
Panel UI copy stays English (existing convention).

## Tasks

- [x] T1 — `modules.ts`: `loginModule` helper + `LoginResult` type, with unit
      coverage (success and failure mapping), mirroring `checkModule`'s test.
- [x] T2 — `server.ts`: the `POST /api/modules/<id>/login` route with the
      guards above; server tests for custom-scheme success, `use_http_oauth` on
      gcal, `no_oauth` on mercadona, and CSRF 403.
- [x] T3 — Client: `api.ts#loginModule`, `main.ts#login` + `[data-login]` wiring,
      `modules.ts` button branch on `redirectUri` + manual-paste hint; web tests
      for the branch and the api call.
- [x] T4 — `pnpm --filter @pontix/panel typecheck && test && build`, then
      `pnpm -r test` green. Manual owner check: Wallapop "Sign in" from the panel
      opens the browser and goes green.

## Acceptance criteria

- In the panel, a custom-scheme connector (Wallapop) shows a working "Sign in"
  button that runs the browser login and, on success, the credential shows as
  present and `check` is green — no token pasted by hand.
- The manual credential field remains available as the fallback.
- gcal's existing HTTP-callback sign-in is unchanged.
- `pnpm -r test` green (panel + the cross-cutting cli/inspect assertions).

## Delivery

Feature branch `feat/oauth-login-helper` (continues the login work) or a new
`feat/panel-connect-button` off it. Strategy `ask-on-risk`. Work-unit commits
per task; PR is the owner's decision.

## Progress

- 2026-11-16: panel architecture mapped (endpoints, CLI-spawn via `run` in
  modules.ts inheriting env, hybrid HTML-shell + client innerHTML UI,
  auth/CSRF guards, no async infra; the connect button already renders but
  `/oauth/start` 404s custom-scheme). Design settled: manifest is the login
  definition (Option A, no new mode field); blocking login with a 5 min timeout.

## Next step

Implement T1–T3 (one panel writer), then T4 verification, then the owner tries
Wallapop sign-in from the panel.
