# Pontix panel

The local control panel. It decides which connectors `pontix serve` runs, and
reports what the last run did — including the one failure that matters for
undocumented APIs: a response whose shape drifted away from its mapper.

It holds no credential. Values live in the environment file `pontix serve`
reads; the panel only ever reports whether a variable is **set**.

## Running it

```sh
PONTIX_PANEL_PASSPHRASE='at-least-twelve-characters' pontix-panel
# → http://127.0.0.1:7801
```

`PONTIX_PANEL_SECURE_COOKIES` is optional (see the variable table). With no
passphrase the panel starts in setup state; see "First run" below.

### First run, without a passphrase

Start it with no `PONTIX_PANEL_PASSPHRASE` and the panel starts in **setup
state** instead of refusing: it prints a block like this in its log, once per
start, and only while no account exists.

```
================================================================
  FIRST-RUN SETUP
  Open http://127.0.0.1:7801 and create your account.
  Setup code:  XXXX-XXXX-XXXX-XXXX-XXXX
================================================================
```

Open the page, enter that code with a username and a password (at least 12
characters), and you are signed in. The code proves you can read the server's
log. It is 100 bits from the system's random source, lives in memory only, is
new at every start, ignores case, spaces and dashes, and stops working the
moment the account exists. A wrong code waits 750 ms like a wrong passphrase;
there is no lockout, which would only let a stranger keep you out.

Until then every route except the page, its assets and icons, `/api/session`
and `/api/setup` answers 401, exactly like a signed-out panel.

The account is `owner.json` beside `PONTIX_PANEL_CONFIG` (mode 0600; a scrypt
hash, never the password). Rules worth knowing:

- A set `PONTIX_PANEL_PASSPHRASE` always wins and behaves as it always did;
  setup is off. `PONTIX_PANEL_NO_AUTH` is unchanged.
- An `owner.json` that exists but cannot be used (corrupt, unreadable, wrong
  version) makes the panel start but refuse both sign-in and setup, and log its
  path and the reason. It is never treated as "no account".
- Deleting `owner.json` while the panel runs does **not** reopen setup: it stays
  locked until restart, so removing a file cannot reopen the claim window.
  After a restart with no file, setup is open again with a new code. That is the
  way back in when the file itself is unusable. In the container it is
  `docker compose exec pontix rm /data/state/owner.json`, then
  `docker compose restart pontix` and `docker compose logs pontix` for the code.
  Connectors and credentials are untouched; sessions of the old account stop
  working.
- `pontix-panel reset-password` sets a new password for the existing account
  (`docker compose exec pontix pontix-panel reset-password` in the container). It
  asks twice without showing it, or reads one line from a pipe. The running
  panel picks it up with no restart, old sessions stop working, and setup never
  opens. It refuses to run as a user other than the file's owner, because the
  panel could not read the result.
- An `owner.json` created by another process during setup ends setup, and
  sign-in works without a restart.

`GET /api/session` answers `{ "signedIn": boolean, "door": "setup" | "account" | "passphrase" | "open", "token"?: string }`
(never the username, nor why a file is unusable). `POST /api/setup` takes
`{ "code", "username", "password" }` as JSON from the panel's own origin and
answers 200 `{ "signedIn": true, "token" }` with the session cookie, 401
`wrong_setup_code`, 400 with the validation code (`username_empty`,
`username_too_long`, `username_invalid_characters`, `password_too_short`,
`password_too_long`), 409 `already_set_up`, or 409 `setup_not_available` when
the panel uses a passphrase or no front door.

Sessions survive a restart, so rebuilding the panel does not sign you out. To
sign every session out, delete the key file beside the config
(`panel.json.key`).

### The first-run guide

Right after setup, and again on every reload until it is finished or skipped,
the panel shows a short guide in two steps instead of an empty Modules view. It
is shown only to a panel whose owner just created the account: an existing
install (an account that already existed, a passphrase, open mode) has no record
and never sees it. **Skip** is always there and ends it for good.

1. **What do you want to connect?** It suggests only connectors that work with no
   account, no credentials, no sign-in browser and no third-party data consent:
   `fuel` and `renfe` (the list, and the reason for each, is
   `src/web/guide-suggestions.ts`). They start unticked and nothing installs until
   you press **Install**, which installs and turns on each one through the same
   verified path as the Catalog, with its own progress, a plain error and a
   retry per connector (one failure does not lose the others). **Continue without
   installing** works, and so does an offline catalog or a connector with no
   compatible version: the row says so and you can go on.
2. **Connect your AI.** The Connect pane's own client choice, token and snippets
   (one shared view, not a copy), with a live line: "Waiting for your AI to
   connect…" turns into "Connected" when an authenticated MCP client completes
   the handshake with the server after the step opened. **Finish** is always
   available. Once connected it shows one example question, one that fits a
   connector you installed or a general one.

State and API (all behind the session, like the other routes):

- The record is `first-run-guide.json` beside `PONTIX_PANEL_CONFIG` (mode 0600,
  written aside and renamed): `{"version":1,"state":"pending"|"finished"}`. A
  successful `POST /api/setup` writes `pending` (a failed write does not fail
  setup). A missing or corrupt record reads as "no guide" and never breaks the
  panel. `finished` is final: a later setup does not bring it back.
- `GET /api/guide` answers `{ "pending": false }`, or
  `{ "pending": true, "connection": { "supported": boolean, "lastAt"?: number, "client"?: string } }`.
- `POST /api/guide/finish` ends it. It needs the CSRF header like every other
  write, is idempotent, and answers 500 `guide_not_saved` if it cannot record it
  (the page still opens the panel and says so).

The "connected" signal comes from the server's status file. `pontix serve`
writes `clients: { count, lastAt?, lastName? }` when an MCP client sends
`notifications/initialized` over the transport, so only a client that passed the
token check and finished the handshake counts: not `/health`, not a refused
request, not a request that never initialises. It records the time and the
client's self-declared name (cleaned, at most 64 characters, escaped wherever it
is shown and never trusted) and nothing else: no token, address or argument.
The page compares `lastAt` with what it read when the step opened, so a client
that connected earlier does not count. A server that does not write the block
(an older one) reads as `supported: false`: the page then claims nothing either
way and the person can still finish. The page asks only while step 2 is on
screen and the tab is visible, and stops once connected, on leaving the step, or
on sign-out.

### Working on the panel

A login on every rebuild is what makes people disable authentication badly, so
there is a supported way to skip it:

```sh
PONTIX_PANEL_NO_AUTH=true pontix-panel
```

This **only works bound to loopback**. On any other address the panel refuses to
start and exits non-zero, because an open panel decides which connectors run and
reports which credentials are set. That refusal is deliberate: it stops a
convenience meant for a rebuild loop from becoming the deployed configuration.

## How this package is laid out

Two halves, and the split is the point.

```
src/
  server.ts  auth.ts  mode.ts       the HTTP server and its front door
  modules.ts status.ts catalog.ts   what it reads to answer with
  icons.ts icon-fetch.ts           artwork on disk, and its one-time download
  config.ts assets.ts
  mcp-servers-api.ts               external MCP servers: the API behind the "MCP servers" section
  mcp-oauth.ts                     the OAuth sign-in to a remote MCP server: start (discovery, client, PKCE) and callback
  mcp-server-test.ts               its "test connection": install, launch, list, close
  page.ts                           the document: markup, styles, one script tag
  web/                              what runs in the reader's browser
    main.ts                         state, wiring, bootstrap
    api.ts                          every request the page makes
    dom.ts                          the only file that touches `document`
    format.ts locale.ts state.ts    pure functions
    i18n.ts   styles.ts             the string table and the stylesheet
    views/                          modules · activity · catalog · nav
```

`src/web/` has its own `tsconfig.web.json`, and that is not bookkeeping: `DOM`
is in its `lib` and nowhere else, so a request handler that reaches for
`document` is a compile error rather than a crash at runtime, and browser code
that reaches for `node:fs` is one too.

**Why the browser code is a directory and not a string.** It used to be 534
lines inside a template literal in `ui.ts` — twenty named functions, all the
rendering, all the fetching. To `tsc` that was a *string*. A stray brace
typechecked clean, shipped, and served a page where no JavaScript ran at all:
the sign-in button did nothing and it read as an auth problem. That happened
twice. A backslash written there was eaten on the way to the browser, so
`/\{(\w+)\}/` arrived as `/{(w+)}/` and silently substituted nothing.

Both of those are now what they always should have been: compile errors, or
tests. A view is a function of a state, so `views/*.test.ts` calls it with a
state it made up and reads the HTML back — no browser, no stubbed `document`,
no sleep. Those assertions used to run through a hand-written DOM shim that
evaluated the page's inline script, and the suite is faster by an order of
magnitude without it.

The page loads `/app/main.js` from this server rather than carrying its code
inline, which is what lets the Content-Security Policy say `script-src 'self'`.
`'unsafe-inline'` is the one directive that makes the rest of a policy
decorative, and the panel no longer needs it.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `PONTIX_PANEL_PASSPHRASE` | — | At least 12 characters, trimmed. When unset (and `PONTIX_PANEL_NO_AUTH` is not `true`) the panel uses the owner account and starts in setup state until one exists; see "First run". |
| `PONTIX_PANEL_NO_AUTH` | `false` | `true` serves with no front door. Loopback only. |
| `PONTIX_PANEL_HOST` | `127.0.0.1` | A container must bind `0.0.0.0` to be reachable. |
| `PONTIX_PANEL_PORT` | `7801` | |
| `PONTIX_PANEL_CONFIG` | `~/.config/pontix/panel.json` | Which module ids are enabled, and the `mcpServers` key (below). The session key sits beside it. |
| `PONTIX_PANEL_SOURCE_URL` | — | Where the source of **your** panel can be obtained. See below. |
| `PONTIX_PANEL_SECURE_COOKIES` | from `PONTIX_PANEL_PUBLIC_URL`, else per sign-in | `true` or `false`, used as stated. Unset: an `https` public URL means `true`, `http` means `false`. With no public URL either, each sign-in decides for itself: the cookie is marked Secure when that request's `Origin` header is https, and not otherwise (no `Origin` counts as not). The header only decides the caller's own cookie. Any other value refuses to start. |
| `PONTIX_CLI` | `pontix` | The panel asks this for `inspect`; it never imports adapter code. |
| `PONTIX_ENV_FILE` | `~/.config/pontix/pontix.env` | Read for variable **names** only. |
| `PONTIX_PANEL_ICONS` | `~/.config/pontix/icons` | Connector artwork. See below. |
| `PONTIX_PANEL_UPDATE_CHECK` | on | `off` skips every registry and GitHub request, and every icon download; the panel then never shows "update available". See below. |
| `PONTIX_PANEL_MODULE_UPDATES` | on in a container | `false` stops the panel installing connectors and their updates into the module layer (`/data/modules`), so no connector can be added (the image carries none). See "Container updates" below. |
| `PONTIX_PANEL_PUBLIC_URL` | — | The panel's external base URL, e.g. `https://pontix.example.com`. When set, the OAuth sign-in redirects to `<it>/oauth/callback` instead of `http://127.0.0.1:<port>/oauth/callback`. Must be `https://` (`http://` only for loopback), the bare origin with no path, query, fragment or credentials; anything else refuses to start. Operator-set only, never read from a request. It is also the base of the download links a connector hands out for files it stored (`<it>/files/<module>/<ref>`); unset, those links use `http://127.0.0.1:<port>`. |
| `PONTIX_FILES_DIR` | `$PONTIX_DATA_DIR/files`, else `~/.config/pontix/files` | Where connectors store files for you to download (for example a Telegram attachment), and where the files you upload from the panel go. Laid out `<module>[@account]/<ref>/blob` for what a connector saves and `<module>[@account]/uploads/<ref>/blob` for what you upload; the Docker image creates it on the volume. Server and panel must see the same path. The panel's Files view shows it but cannot change it; see [The Files view](#the-files-view). |
| `PONTIX_FILES_MAX_BYTES` | `52428800` (50 MiB) | Largest file a connector may store or you may upload; a bigger one is refused before or while it is written, and nothing is kept. |
| `PONTIX_FILES_MAX_TOTAL_BYTES` | `1073741824` (1 GiB) | Cap on everything stored, all connectors together and your uploads included, so a runaway download cannot fill the data volume (which also holds your secrets). A save that would pass it first deletes expired files, then is refused with `invalid_input` naming this variable; a stream that grows past it is stopped and its partial file removed. An upload that would pass it is refused with 507 (nothing is swept to make room: uploads never expire, so delete something). |
| `PONTIX_FILES_TTL_DAYS` | `7` | How long a file a connector stored stays. Older ones are deleted at server start and, when a file is saved, at most once an hour, and their links answer 404. Files you upload are not touched by this: they stay until you delete them. |
| `PONTIX_MCP_PUBLIC_URL` | — | The MCP address clients use, shown in the Connect pane. Set by the Docker image. |
| `PONTIX_HTTP_TOKEN_FILE` | — | File holding the MCP bearer token the Connect pane shows. Set by the Docker image. |
| `PONTIX_STATUS_FILE` | `~/.config/pontix/status.json` | What a `pontix serve` run publishes. Pass the same path to `pontix serve --status-file`. |
| `PONTIX_CONFIRMATIONS_FILE` | `~/.config/pontix/confirmations.json` | What a read-only `pontix capture` against your own account found, per connector. Written by the panel after a passing check or sign-in; never contains a credential. |

### The audit log

Next to the status file (same directory), `pontix serve` appends `audit.jsonl`: one JSON line per tool call, for connectors and for external MCP servers alike, with `ts`, `source` (`connector` or `mcp-server`), `module`, `tool`, `outcome`, `durationMs` and, on a failure, `errorCode`. It holds **metadata only**: never arguments, results, error messages, header or env values. The file is private to your user (mode 0600) and is rotated at 10 MB, keeping three older files (`audit.jsonl.1` to `.3`). A write that fails is logged once and dropped; it never fails a call. Without a status file there is no audit log.

### `mcpServers` in `panel.json`

`panel.json` also carries an optional `mcpServers` key for external MCP servers ([#176](https://github.com/getpontix/pontix/issues/176)) that Pontix connects to as a client. `pontix serve` reads it at start and follows later saves; the schema and its validation live in `@pontix/core` (`parseMcpServers`). The "MCP servers" section of the panel manages it: the page lists the installed servers and, below them, an always-visible curated catalog (Dokploy, GitHub, Notion and others; each entry pins an exact version and integrity in `src/web/mcp-catalog.ts`; one already installed is marked "Added") followed by a "Custom (advanced)" form; see [docs/mcp-servers.md](../../docs/mcp-servers.md) for the guide and the threat model. It holds **no secrets**: a credential is only a reference (`{ "secret": "mcp.<serverId>.<name>" }`) into the secret store. A stdio server needs an exact pinned `version` (no ranges or tags). An entry that does not validate is dropped on read and the rest of the file still loads; unknown keys elsewhere in the file are kept on write.

#### The MCP servers API

Behind the same session and CSRF checks as every other route. Writes need the `x-pontix-token` header; a panel with no front door skips both, like the rest. Because a write here can name any npm package and a test runs it, every write also has to look like it came from the panel's own page, even with no front door: `Content-Type: application/json` (`415` otherwise; `DELETE` has no body), an `Origin`, when sent, equal to the `Host` (`403`), and a `Host` the panel expects (`403`): its `PONTIX_PANEL_PUBLIC_URL` host, and loopback on its own port when it is bound to loopback. Bound to every interface with no public URL, the expected host is not known and only the first two checks apply. A reverse proxy in front of the panel must pass the original `Host` through (Traefik and Caddy do by default; nginx needs `proxy_set_header Host $host;`), or these writes are refused. Bodies are limited in bytes (256 KB).

| Route | What it does |
| --- | --- |
| `GET /api/mcp-servers` | `{ canStore, runtime: { reported, running }, servers, invalid }`. Each server: its configuration, `env` / `headers` as `{ kind: "value", value }` or `{ kind: "secret", set }` (set or not, never the value), `tools`, `writeConsent`, and `status` (`state`, `problem`, `listing`, `tools`, `toolCount`, `needsConsent`) when `pontix serve` has reported it. `invalid` lists the entries of `panel.json` that did not validate, with the reason. |
| `POST /api/mcp-servers` | Adds a server, off. Body: `id`, `transport`, and for `stdio` `package`, `version` (exact), optional `integrity`, `bin`, `env`; for `http` `url`, `headers` and optionally `oauth` (`{ scope?, clientId?, clientSecret?: { secretValue } }`, the secret stored as `mcp.<id>.oauth_client_secret`); optional `limits`. A field of the other transport is refused (`unknown_field`). Each env var or header is `{ "value": "..." }` or `{ "secretValue": "...", "prefix": "Bearer " }` (headers only); a secret value goes to the secret store under `mcp.<id>` and `panel.json` keeps the reference. A header's secret is stored under its name with `-` read as `_` (`X-Api-Key` is `mcp.<id>.X_Api_Key`); a name that still does not fit the store is `400 bad_secret_name`, and two headers that map to one secret name are `400 invalid_server`. A header's name may not be one Pontix sets itself (`Host`, `Content-Type`, `Accept`, ...), and `url` is https (or http to loopback) with no query or fragment. Refuses an id that is a connector's (installed or in the catalogue) or `pontix`. |
| `PUT /api/mcp-servers/:id` | Edits the fields it names. `env` / `headers` are patched by name: a name left out is kept, a new `secretValue` replaces, `null` removes the name and its secret. Changing `package` or `version` drops the pin unless the request brings a new `integrity`. The transport cannot change. `oauth` is patched by field (`null` clears one; `clientSecret` is `{ secretValue }` or `null`), and `oauth: null` removes OAuth and forgets every `mcp.<id>.oauth_*` secret; changing `url` or `clientId` forgets the stored sign-in (`oauth_tokens`, `oauth_client`). |
| `POST /api/mcp-servers/:id/oauth/start` | Starts the OAuth sign-in of an `oauth` server (session and CSRF header, like every write): discovery, the configured or a stored or a dynamically registered client, PKCE and `state`. Answers `{ authorizationUrl }`; the provider then redirects the browser to the panel's `GET /oauth/callback` (before the session gate, protected by `state`), which stores `oauth_tokens` (and `oauth_client` when it registered one). Errors: `404 unknown_server`, `400 not_oauth`, `409 oauth_client_needed` (no registration: ask for a client id), `502 oauth_discovery_failed`, `501 no_credential_store`. The view's `status` also carries `problemCode` (`sign_in_required`, `missing_secret`). |
| `DELETE /api/mcp-servers/:id` | Removes the entry and every secret stored for it. Works on an entry that failed to parse, which nothing else can remove. The install under the data directory is left alone (a known gap: nothing cleans it up yet). |
| `PUT /api/mcp-servers/:id/enabled` | `{ "enabled": true }` or `false`. |
| `POST /api/mcp-servers/:id/test` | Starts a test in the background and answers `202 { runId, state }` at once, or joins the one already running for that server (one at a time per server, so a double click installs once). The test installs the pinned version, starts it as `pontix serve` would, lists its tools and stops it; the first install can take minutes, which is why the request does not wait. Needs `PONTIX_DATA_DIR` (or `PONTIX_MCP_SERVERS_DIR`). |
| `GET /api/mcp-servers/:id/test` | The latest test: `{ state: "running", runId, startedAt }`, or `{ state: "done", runId, startedAt, finishedAt, ... }` with the outcome kept until the server is removed or its package, version or url changes (then `404 no_test`). The outcome is `ok: false` with `error: { code, message }` (the install, launch or `PontixError` code; `timeout`; for a remote server also `missing_secret`, `invalid_header`, `auth_failed`, `upstream_unavailable`, and `upstream_changed` when the server redirects, which is refused and names the origin it pointed at), or on success `server`, `toolCount`, `integrity: { pinned, observed }` (stdio only: a remote server has no package to pin) and `tools`, each with `name`, `title`, `description`, `inputSchema`, `annotations`, `fingerprint`, `access` (`read-only` or `writes`), `destructive`, `enabled` and `consented`. Testing never writes `panel.json`: to pin `observed`, send it as `integrity` in an edit. A failure's details (error name, code, a scrubbed and cut message) and the child's stderr go to the panel's log, not to the answer. |
| `PUT /api/mcp-servers/:id/tools` | `{ "tools": { "<name>": true }, "consent": { "<name>": { "fingerprint": "sha256-..." } } }`. Read-only tools need no consent. Turning a write tool on needs its consent in the same request, naming the fingerprint the last test showed (`409 stale_fingerprint` when it is not); the stored consent is `{ confirmedAt, annotations, fingerprint }`. Re-saving a tool that is already on never needs consent again (a panel that restarted has forgotten its last test); send a consent for it to confirm a changed tool. Turning a tool off removes its consent. |

The test runs in the panel's process, against the directory `pontix serve` installs into; the installer builds aside and renames, so both can want the same version. What the server serves is decided by `pontix serve`, which recomputes each write tool's fingerprint and serves it only while it matches the consent.

## The MCP servers view

The **MCP servers** section sits next to Connectors and is separate from them. It manages third-party MCP servers whose tools Pontix passes on to your AI. A server is code someone else wrote, run on this machine with your permissions; Pontix pins the version and checks the integrity, but this is not a sandbox. Only add servers you trust.

The flow, using the API above:

1. **Add.** Pick an id (`[a-z0-9-]`), the npm package and an exact version, and optionally the executable and environment variables. A variable is a plain value or a secret. Secrets are typed into a password box, go to the credential store, and are never shown again: an existing secret shows only `set` or `not set`, with Replace and Clear. Saving a new server, or a new package or version, needs you to tick that you trust the package. For a remote (`http`) server the form takes a URL and headers instead (each a plain value or a secret, a secret with an optional prefix such as `Bearer `); its acknowledgement is about the data sent to the service, not about code, and is asked again only when the URL changes. Edit and Test work for both kinds; a remote success has no integrity row and nothing to pin.
2. **Test connection.** Starts a background run and polls it; you can stop waiting at any time (the run continues on the server). On success it shows the server's name and version, how many tools it lists and the observed integrity, with **Pin this integrity** when it is not pinned or differs from the pin.
3. **Choose tools.** Read-only tools start on; tools that can write start off. Turning a write tool on opens a confirmation naming the tool, its description and annotations, and saying the AI will be able to run it. Confirming sends the fingerprint seen in the test along with the save. If the tool changed since, the save is refused and the view asks you to test again. Tool names and descriptions come from the server: they are shown as text only.
4. **Switch on or off, edit, remove.** The state badge (`ready`, `starting`, `unavailable`, `stopped`) and the list of tools awaiting confirmation come from what `pontix serve` last reported; without a report the view says the status is not available yet. Entries of `panel.json` that do not validate are listed with the reason and can be removed.

The Activity view lists the latest 200 calls, kept across restarts: it merges this run (which carries error detail) with the tail of `audit.jsonl` beside the status file. The red drift alert comes from the current run only. While the section is open and the tab visible it refreshes every 10 seconds. Calls are labelled `MCP server: <id>` or `connector`.

## Update checks, and what the panel contacts on the network

The panel's update checks contact two hosts, both public, both read-only.
For each installed `@pontix/adapter-*` connector it asks `registry.npmjs.org` for
the package's `latest` version (a GET of the abbreviated metadata, nothing sent
but the package name) and compares it with the installed version. It never asks
about any other name. For Pontix itself it asks `api.github.com` for the
releases of `getpontix/pontix` (one GET, nothing sent but a generic
`pontix-panel` user agent). The browser never talks to either: the requests are
made by the panel process, so the page's policy stays `connect-src 'self'`.

- Results are cached in memory, five minutes after a failure; otherwise an hour
  for the npm check and 15 minutes for the Pontix release check, so a new
  release shows up soon after it is published. Each call times out after three
  seconds. Offline, the answer is "unknown" and the
  module list is unaffected. The check runs after the page has drawn, through
  `GET /api/updates`, behind the same session as every other read.
- A prerelease under `latest` is never offered over a release.
- Set `PONTIX_PANEL_UPDATE_CHECK=off` to make no request at all, to npm or GitHub.
- In a container, installing an update (see "Container updates") also contacts
  `registry.npmjs.org` (manifest, attestations, tarball) and
  `tuf-repo-cdn.sigstore.dev` (the Sigstore trust root, cached in `/data/tuf`).
  Verification itself is offline: the signed bundle comes from the registry.
  `PONTIX_PANEL_UPDATE_CHECK=off` does not stop it, because it only runs when you
  press Update or Install; `PONTIX_PANEL_MODULE_UPDATES=false` removes the buttons.
- What the badge tells you to do depends on how the connector was installed
  (`pontix inspect` reports it as `install`): in a checkout, `git pull && pnpm
  install && pnpm -r build`; in a container (detected from `/.dockerenv` or
  `/run/.containerenv`), an **Update** button that installs the verified release in
  place (see "Container updates" below), or, with `PONTIX_PANEL_MODULE_UPDATES=false`,
  a note that installing in place is off; from npm, an **Update** button. Outside a
  container the new version applies once your MCP client restarts `pontix serve`:
  an adapter package installed by a package manager is never picked up by a running
  server. A container update is applied live, with no restart.

### Updating Pontix itself

The bar at the bottom of the page appears when a package of this repository has a
release newer than the one the build was made from. The installed versions are
those in `.release-please-manifest.json`: the Docker image bakes it in at
`/app/.release-please-manifest.json`, and a source checkout has it at the
repository root. Without it the panel shows nothing. The latest versions come
from the GitHub releases (`GET /api/pontix-update`, behind the session, cached 15
minutes, five minutes after a failure); drafts and prereleases are ignored.

**What's new** opens the release notes of everything newer than what you run, as
text: the notes are never interpreted as HTML, and links in them are kept only
when they point into `getpontix/pontix`. The dialog also gives the steps to
copy: `docker compose pull && docker compose up -d` in a container (if you pin
the image by digest, change the pinned digest instead), or `git pull && pnpm
install && pnpm -r build` in a checkout. The panel never updates itself.
Dismissing the bar is remembered in the browser for that set of versions.

### The Update button

For an npm install the row shows an **Update** button next to the exact command
it will run, and asks for confirmation first. The browser sends only the module
id (`POST /api/modules/<id>/update`, same session and CSRF rules as every other
write): the package, the target version (the registry's `latest`, checked as a
release newer than the installed one) and the directory all come from the server.
The command runs without a shell, with a three-minute timeout, one at a time per
connector, in the directory whose `node_modules` holds the package (`installRoot`
in `pontix inspect`):

| Where the connector is installed | Command |
| --- | --- |
| A project with `pnpm-lock.yaml` | `pnpm add @pontix/adapter-<id>@<version>` in that project |
| A project with `yarn.lock` | Not run. The panel shows `yarn add @pontix/adapter-<id>@<version>` for you to run |
| Any other project | `npm install --no-audit --no-fund @pontix/adapter-<id>@<version>` in that project |
| npm's global prefix | `npm install --global --no-audit --no-fund @pontix/adapter-<id>@<version>` |

A checkout gets instructions and no button; so does a panel inside a container
with `PONTIX_PANEL_MODULE_UPDATES=false` (a container with it on updates in place,
see "Container updates"). If
the install fails, the last lines of its error output are shown in the row. A
running `pontix serve` keeps the old code in memory, so after a successful
update **restart your MCP client**; the panel says so.

## The catalogue

The Catalogue lists every connector, and a connector is in one of three states:

| State | What it means | Source |
| --- | --- | --- |
| **added** / **installed, not added** | Pontix found the package. Add or remove it here; added connectors appear under Modules. | `pontix inspect` |
| **built, not installed** | The package exists in this project but is not a dependency of wherever Pontix runs. The row shows the `pnpm add` line. | `catalog.json` |
| **requests captured, adapter not built** | No adapter exists. There is nothing to add, so no button is offered. | `catalog.json` |

Connectors show as tiles under **Added**, **Available** (installed but not
added, or installable) and **Planned**. A search box (id, name, category,
description) and category chips with counts narrow them; the counts follow the
search.

Adding a connector to the catalogue means adding an entry to `catalog.json` —
never editing the panel. Anything `pontix inspect` can discover must **not** be
listed there: two sources describing one connector can disagree.

`category` comes from the adapter's own manifest (`AdapterCategory` in
`@pontix/core`), so the panel keeps no table of service ids.

**Adding is not installing.** The Add and Remove buttons enable and disable a
connector Pontix already found. Installing a package is a separate action,
described next.

### Where the list comes from

The panel asks npm for the official `@pontix/adapter-*` packages and merges them
with `catalog.json`, so a connector published after this panel was built still
shows up, with its latest version and description. When npm cannot be reached
the panel shows the bundled list and a short line saying it may be incomplete.
Nothing outside the `@pontix/adapter-*` scope is listed or installable: the
panel never installs a package a request names, only an official one it
resolved itself.

### Installing a connector

Outside Docker, a connector that is not installed has an **Install** button. The
row shows the exact command first (the package manager is detected from the
install's lockfile); the button runs it, shows the tail of the output if it
fails, and then marks the row as installed. A running `pontix serve` keeps the
old code in memory, so **restart your MCP client** to load the new connector.
A checkout or a layout the panel does not recognise gets the command to run by
hand instead of a button.

Inside Docker the container is read-only, so no package manager runs, and the
image carries no connector. With module updates on (the default in a container)
every official connector gets an **Install** button: the panel downloads it into
the module layer, verifies it exactly as it does an update, and the running
server loads it live. The new connector starts switched off; enable it like any
other. See "Container updates". With `PONTIX_PANEL_MODULE_UPDATES=false` there is
no button and no way to add a connector: the row says to turn module updates on.

## Docker

The root `compose.yaml` runs the panel (7801) and `pontix serve --http` (7800)
from one image, with one volume at `/data`:

```sh
docker compose up -d
docker compose logs pontix   # the one-time setup code; then open http://localhost:7801
```

No variable is needed. `PONTIX_PANEL_PASSPHRASE` still works and takes precedence.

- `/data/secrets` holds the credential store, `/data/key` the key that opens it
  (`secret.key`) and the MCP bearer token (`http-token`), `/data/state` the
  panel's own files. All three are mode 0700 and the key never sits beside the
  store. The key and the token are generated on first start; the token is never
  logged, and its path reaches the panel as `PONTIX_HTTP_TOKEN_FILE`.
- Both ports are published on `127.0.0.1` only. Without `PONTIX_PANEL_PUBLIC_URL`
  the panel's port is the same on both sides because the Google Calendar sign-in
  redirects to `http://127.0.0.1:<port>/oauth/callback`.
- Docker Compose 2.23.1 or later is required (inline `configs.content`;
  introduced in that version per the Compose file reference).
- Tags of `ghcr.io/getpontix/pontix`: `latest`, `X.Y.Z` (the `@pontix/cli`
  version) and `sha-<commit>`, for linux/amd64 and linux/arm64.
- The compose file passes `${PONTIX_PANEL_PASSPHRASE:-}` and
  `${PONTIX_PANEL_SECURE_COOKIES:-}` on, filled from the shell or a `.env` file
  next to it, not from `env_file:`; empty counts as unset. Using `env_file:`
  instead? Delete those two lines, as the root README shows.
- The owner account (`owner.json`) and the session key (`panel.json.key`) live in
  `/data/state` on the volume, mode 0600 and owned by `node`, so they survive
  restarts and image updates. The MCP server process never receives the
  passphrase and does not read the account.
- Mercadona and Wallapop sign in through a real browser, and the image has none:
  see "Browser sign-in in Docker" below.
- Migrating a volume from the old panel-only image: see the root README's
  rename notes.

### Google Calendar sign-in on a remote host

By default the panel builds the redirect address from the address it is bound
to, and a wildcard bind (the image binds `0.0.0.0`) becomes `127.0.0.1`, so the
sign-in only works from a browser on the Docker host itself. For a panel you
reach by name, tell it where that is:

```sh
PONTIX_PANEL_PUBLIC_URL=https://pontix.example.com
```

The redirect is then `https://pontix.example.com/oauth/callback`. Register that
exact address on a Google "Web application" client; the step-by-step is in the
[Google Calendar connector README](../../adapters/gcal/README.md#setting-up-your-google-client).
The value is the bare origin: the panel is served from `/` and cannot run under
a path prefix, so a value with a path is refused at start. Put TLS in front of
the panel and set `PONTIX_PANEL_SECURE_COOKIES=true`.

An SSH tunnel still works without this setting, if you would rather not expose
the panel: forward the port while you sign in, from the machine whose browser you
use, and open the panel through the tunnel too.

```sh
ssh -L 7801:127.0.0.1:7801 user@docker-host
# then browse http://127.0.0.1:7801 (the panel) and press Sign in with Google
```

This needs the compose default, which publishes the panel on the host's
`127.0.0.1:7801`, and `PONTIX_PANEL_SECURE_COOKIES` unset or `false` for that session
(with `true` the panel expects HTTPS). The callback
route does not need the panel's session cookie; the one-time `state` protects it.
A "Desktop app" client allows that loopback redirect.

### Connect a client

The **Connect** pane shows the MCP address and token and a snippet to paste into
Claude Code, Codex CLI, VS Code, Cursor and Claude Desktop (through
`mcp-remote`), each with a Copy button. The token is masked until you press
Show, and Copy always puts the real one on the clipboard.

Each client gets one thing to run or paste, picked so the token stays out of
config files (pick your system with the macOS / Linux / Windows switch; the
page starts from your browser's):

- **Claude Code** on macOS and Linux: one command that stores the token in the
  system keychain (`security add-generic-password` / `secret-tool store`, which
  prompt for it, so it is in no shell history or process list) and registers the
  server with a `headersHelper` that reads it back on every connection. Run it
  again after rotating the token. The pane lists the steps above
  the command, in order: run it, give it the token, check with `/mcp`. The
  prompt ("password data for new item" on macOS) wants the token and not a
  password of your own, pasted twice on macOS with nothing showing while you
  paste; the token is copied after the command, or the command would replace it
  on the clipboard. Below the command is the address it points to, so two
  installs can be told apart. Windows has no one-line store, so it sets
  `PONTIX_AUTH` with `setx` and the header uses `${PONTIX_AUTH}`.
- **Codex CLI** and **Cursor**: the config file names the environment variable
  `PONTIX_AUTH` (`bearer_token_env_var` / `${env:PONTIX_AUTH}`); the snippet also
  exports it. Cursor must see the variable where the app starts.
- **VS Code**: `.vscode/mcp.json` prompts for the token once (`promptString`
  with `password`) and keeps it in its secret storage.
- **Claude Desktop**: the only client that keeps the token in its own file
  (`env.PONTIX_AUTH`, through `mcp-remote`); keep that file private.

- `GET /api/connect` is the only route that returns the token. It sits behind
  the session like every read, is sent `Cache-Control: no-store`, and the page
  asks for it only when the pane opens and drops it when you leave. The token
  appears in no other response, in the page HTML, or in any log line.
- It reads the token from the file in `PONTIX_HTTP_TOKEN_FILE` (set by the
  image's entrypoint) and the address from `PONTIX_MCP_PUBLIC_URL` (default
  `http://localhost:7800/mcp`). Remap 7800 or reach the server by another name?
  Set the variable, and `PONTIX_HTTP_ALLOWED_HOSTS` on the server: the server
  answers only when the request's `Host` header equals one of its entries
  exactly (case-sensitive, port included only when the client's URL has one), so
  `https://pontix-mcp.example.com/mcp` needs `pontix-mcp.example.com`, not
  `pontix-mcp.example.com:443`. The variable replaces the loopback defaults.
- If you bring your own token with `PONTIX_HTTP_TOKEN`, no file exists, so the
  pane shows the snippets with a `<your token>` placeholder.
- Run the panel outside Docker and neither variable is set: the pane explains
  how to start `pontix serve --http` and shows no token.
- Claude.ai and ChatGPT web connectors run in the vendor's cloud and cannot
  reach localhost, so they cannot use a loopback address; the pane says so only
  when the address is one.

### Browser sign-in in Docker

`compose.yaml` starts a second container, `browser`: a Chromium with a desktop
you open in a tab (http://localhost:3000 on the Docker host). When you press Connect on Mercadona
or Wallapop, the panel shows an "Open the sign-in browser" link; open it and
sign in there. Solving the reCAPTCHA is yours to do, by hand, in that window:
during a sign-in pontix only listens for the one response it was told to wait
for, and never clicks, types or solves anything. (A connector that declares
`browserOrigins` may also run its data calls, never the sign-in, inside this
browser; see docs/adapter-guide.md.)

- The CLI reaches the browser over CDP (`PONTIX_LOGIN_CDP_URL`, set to
  `http://browser:9223` in the compose file) and opens a fresh, empty browser
  context for each sign-in. Closing the context discards its cookies and storage,
  so what you sign in with is not left in the sidecar. Chromium's own profile and
  the desktop's settings live in a memory-only `/config`, so nothing survives a
  restart of the container either. What is kept is the credential pontix stores,
  in `/data` of the `pontix` container, as for any other sign-in.
- The DevTools port (9223) is not published; only the compose network reaches it,
  and whoever reaches it controls the browser. The desktop (3000) is published on
  `127.0.0.1` only and asks for a password, so being able to reach the port is not
  enough to use the browser while a sign-in is open. Pontix generates that
  password on first start, into the `browser-auth` volume (user `pontix`), so
  there is nothing to configure. The panel reads it and opens the viewer already
  signed in; the links drawn on the page carry no password, so a link opened any
  other way asks for it. To read it yourself:
  `docker compose exec pontix cat /browser-auth/password`. Basic auth is not
  encryption: never publish 3000 beyond the host without TLS in front.
- Plain HTTP works only on the Docker host. The desktop refuses to run outside a
  secure context, and browsers treat `localhost` as one but not a LAN address:
  `http://192.168.1.120:3000` shows "This application requires a secure
  connection (HTTPS)". The same container serves HTTPS on 3001 with a certificate
  it generates (self-signed, so the browser warns once). To sign in from another
  machine, set `PONTIX_BROWSER_ADDRESS` to the Docker host's LAN address (default
  `127.0.0.1`; it moves 3001 only, 3000 always stays on the host) and `PONTIX_LOGIN_VIEW_URL` to
  `https://<host>:3001`. The panel logs a warning at start when
  `PONTIX_LOGIN_VIEW_URL` is `http://` to any host other than loopback.
- Different host ports: `PONTIX_BROWSER_PORT` (HTTP, default 3000) and
  `PONTIX_BROWSER_HTTPS_PORT` (HTTPS, default 3001). A different address for the
  link (a reverse proxy, say): set `PONTIX_LOGIN_VIEW_URL`.
- Behind an HTTPS proxy (forward to 3001 with scheme https; a proxy on the same
  host may also use 3000): `PONTIX_LOGIN_VIEW_URL` accepts any `http://` or
  `https://` address, so `https://signin.example.com` is a valid value and the
  panel builds the link from it. The password is added to that URL as basic-auth
  userinfo (`https://pontix:<password>@signin.example.com`) by the panel, which
  hands it only to the signed-in page; the page uses it solely to open the window,
  and only when the address has the same origin as `PONTIX_LOGIN_VIEW_URL`. No
  link drawn on the page, log line or error carries it. Over HTTPS the
  credentials are encrypted in transit, which is the point of the proxy. The
  proxy must forward the `Authorization` header to the browser container (do not
  add its own access list in front of the same host) and support WebSockets,
  which the desktop uses. If the credentialed URL does not sign you in, the
  viewer asks for the login: user `pontix` and the password from
  `docker compose exec pontix cat /browser-auth/password`. Not tested here
  through a proxy; the code paths above are what this is based on.
- `PONTIX_LOGIN_VIEW_PASSWORD_FILE` and `PONTIX_LOGIN_VIEW_USER` (default
  `pontix`) tell the panel where the viewer's login is. The image sets them when
  `/browser-auth` is mounted; set them yourself if you protect the viewer some
  other way. Used only with `PONTIX_LOGIN_VIEW_URL`. If the file cannot be read
  or is empty the panel logs a warning (never the value) and links to the plain
  address.
- Without the sidecar, unset `PONTIX_LOGIN_CDP_URL` and the CLI launches Chrome on
  its own machine, as outside Docker.

### Updating the images

- **Pontix.** `docker compose pull && docker compose up -d` follows `latest`. To
  update on purpose, pin `image: ghcr.io/getpontix/pontix:X.Y.Z`, or the digest
  (`docker buildx imagetools inspect ghcr.io/getpontix/pontix:X.Y.Z` prints it:
  `image: ghcr.io/getpontix/pontix@sha256:...`), and change it when you choose.
  `sha-<commit>` tags never move; the `X.Y.Z` and `latest` tags can, if a version
  is published again.
- **Sign-in browser.** `compose.yaml` pins `lscr.io/linuxserver/chromium` by tag
  and digest. To bump: choose a tag from the image's package page, get its digest
  with `docker buildx imagetools inspect lscr.io/linuxserver/chromium:<tag>`,
  replace both in the `image:` line, then
  `docker compose pull browser && docker compose up -d browser`. Check a sign-in
  after bumping: Pontix relies on the image's DevTools forwarding (`cdp-forward`)
  and `RESTART_APP`.
- The `browser` service has a healthcheck that asks Chromium for
  `http://127.0.0.1:9222/json/version` with `curl`, which the image ships. It does
  not probe port 3000, which answers 401 without the viewer's login.

### Container updates: how a connector is verified before it runs

**In the panel.** In a container the **Update** button on a connector with a
newer official release downloads, verifies and installs it into the module layer,
then the running server swaps it in within a couple of seconds: the row says
"Updated to vX; applied live, no restart needed." The version installed is always
the registry's `latest`, read by the panel; the request carries only the
connector id.

**Going back.** An update keeps the version it replaced: its directory stays in
the layer and `previous.json` (`{ "<id>": { "version", "keptAt" } }`) records it
and when. For a week (`ROLLBACK_OFFER_DAYS`) after that, the connector's row shows
a small link under "Running vX.", **Trouble with vX? Go back to vY**; then only
the offer is withdrawn, the kept files stay until the next update and the route
still works (`POST /api/modules/<id>/rollback`, the same session and CSRF rules
as the other routes). A plain `"<version>"` entry, as an earlier build wrote, counts as
kept when the file was last written. Going back stamps the version it leaves, so
the link to undo it shows again for a week. It needs no network: it checks the kept directory again against the
image's core, swaps `active.json` and `previous.json`, and the running server
swaps live exactly as for an update, so going back again undoes it. Only one
earlier version is ever kept: the next update replaces it and deletes its files.
Refusals: `no_previous` (409, none is kept, or its files or fit are gone),
`busy` (409, an install is running) and `core_incompatible` (the kept version no
longer fits the image's core). Uninstall drops the kept version with the
connector.

**Installing a connector.** The image carries none, so every connector is
installed here. The catalogue shows **Install** on an official connector that is
published (`POST /api/catalog/<id>/install`; the descriptor is `kind: "layer"`).
It goes through the same checks as an update, the running server loads it
without a restart, and it appears in the list switched off, with its settings and
credentials like any other. It is shown as "Running vX." with an **Uninstall** button
(`POST /api/modules/<id>/uninstall`). Uninstall removes it from the layer,
switches it off and takes it out of the running server, live; credentials you
saved for it stay. Its files are deleted at the next start.

A connector that needs a library of its own (anything beyond `@pontix/core`) can
be installed too, as long as the exact libraries are pinned inside the signed
tarball: the release workflow embeds `pontix-deps.json`, the full dependency
closure with each package's exact version and sha512 integrity taken from
`pnpm-lock.yaml`. The panel reads it only after our signer, provenance and
checksum checks passed, downloads each library from the npm registry (and only
there), refuses any integrity mismatch, floating range or install script, and
never compiles anything. A library that needs native code to be built is
refused; so is a connector published before the manifest existed (it asks for a
newer release of the connector). Connectors with no libraries (Renfe, Lupa) need
no manifest.

**Upgrading from a baked image.** A deployment that never recorded a choice
(no `panel.json`) served every connector the image carried. On the new image its
layer is empty, so it comes back with no connectors and you install them from the
catalogue; the panel records a choice at that first start, with every connector the
layer holds at that moment enabled (none here), so everything installed afterwards
starts switched off until you enable it. A deployment that did record a choice reinstalls its
enabled connectors at start, as above. Credentials and settings are kept.

**Without network.** A fresh or lost data volume has an empty layer, so its
first start **needs network access** (`registry.npmjs.org` and
`tuf-repo-cdn.sigstore.dev`) to install every connector it enables; until then
those connectors are reported per connector as not installed. A volume that
already holds its connectors keeps working offline: they run from
`/data/modules` with no request, and the start-up install only acts on enabled
connectors the layer lacks.

**At start.** Once the panel is listening, it checks the connectors enabled in
`panel.json` against what `pontix inspect` lists (the module layer). Each
enabled id that nothing holds is installed from npm at the newest official release
whose `@pontix/core` peer range accepts the image's core (not blindly the
registry's `latest`, which may need a newer core than the image carries), through
the same installer and the same checks as the Install button (signer, provenance, checksum, pinned libraries). This is what lets an
existing install keep working across image upgrades, now that the image carries
no connector: a fresh or upgraded volume that enables Telegram installs it by
itself, so **the first start needs network access to `registry.npmjs.org` and
`tuf-repo-cdn.sigstore.dev`** for every enabled connector the layer lacks.
It runs in the panel, which owns the config and the installer; `pontix serve`
never waits for it, serves what it already has, and picks each connector up
live through the layer watcher when its install finishes.

- It installs only ids that are enabled, never enables anything, and ignores
  (and logs) anything in `enabled` that is not a connector id. A connector that
  is already in the layer causes no request.
- Failures are per connector. Each is logged
  (`start-up install <id>: gave up (<code>)`) and shown as a note on the
  Modules page ("telegram is enabled but could not be installed: ..."); the
  other connectors are installed regardless. The page shows the state as of its
  last load, so reload to see a retry's outcome.
- Retry policy, bounded: at most six attempts per connector per start, the first
  at once and then after 1, 2, 4, 8 and 16 minutes, re-reading the config each
  round (a connector disabled or installed meanwhile is dropped). Only failures
  that can pass are retried (no network, an unreachable registry or trust root,
  a volume that cannot be written). A refusal of the package itself (wrong
  signer, no provenance, checksum mismatch, an unpinned or native library, a
  core the image does not satisfy) is final until the next start, because
  another attempt cannot change it. After the sixth attempt the note says it
  will be tried again at the next start.
- With `PONTIX_PANEL_MODULE_UPDATES=false`, or with `PONTIX_PANEL_UPDATE_CHECK=off`
  (no registry request is allowed), nothing is installed; the page says the
  connector is enabled but not installed and which setting to turn on.

A refusal (wrong signer, no provenance, checksum mismatch, a core the image does
not satisfy, an unpinned or native library, no network) is shown in the row with
its reason, and nothing is written. Set `PONTIX_PANEL_MODULE_UPDATES=false` to turn
this off: the panel then says there is no button and that module updates are
off, and no connector can be added. The layer
(`/data/modules`) and the Sigstore trust-root cache (`/data/tuf`) live in the data
volume, so they survive a container being recreated and are cleaned up once, at
panel start.

Trust model: whoever holds the panel passphrase can change which *official,
verified* connector version runs, without access to the host. They cannot install
anything that was not built and signed by this repository's release workflow.

In a container every connector lives in the module layer
(`<data dir>/modules`, or `PONTIX_MODULES_DIR`): the image holds none, so a new
connector or a new connector version never needs a new image. The panel installs
an **official** connector, or a newer version of one, into the layer and the
running server swaps it in or adds it live; **uninstall** removes it. An update
keeps the one version it replaced (`previous.json`) so the panel can go back to
it. Directories neither file references are deleted at the next start, never
while a server may still be running from them. The installer
lives in `src/module-layer.ts`. Before anything is activated it checks, in order,
and refuses (writing nothing) at the first failure:

1. **What is asked for.** Only `@pontix/adapter-<id>` at a plain release
   (`1.2.3`: no prerelease, no range, no tag). The name, the registry and every
   URL come from the installer, never from a request.
2. **Provenance, fail closed.** The version must carry a Sigstore-signed SLSA
   provenance statement, verified with the `sigstore` package against the
   Sigstore trust root (fetched through TUF into `<data dir>/tuf`). The signer is
   pinned: GitHub Actions' OIDC issuer, and the identity
   `https://github.com/getpontix/pontix/.github/workflows/release.yml@refs/heads/main`.
   The signed statement must also name this exact package and version as its
   subject, carry the same sha512 the registry publishes as `dist.integrity`, and
   record that very workflow (repository, path, `refs/heads/main`) as its build.
   No attestation, a bad signature, or another signer or workflow means no install.
3. **Integrity.** The tarball must come from the registry's own origin. It is
   downloaded once, into memory (at most 20 MB), its sha512 compared with the
   attested digest, and unpacked from those same bytes.
4. **A safe unpack.** The archive may hold files and directories under
   `package/` and nothing else: a symlink, hardlink, device, absolute path, `..`,
   anything outside the prefix, or a bundled `node_modules` refuses the whole
   archive. It is written to a temporary directory inside the layer and renamed
   into place only when every check has passed.
5. **It must fit the image.** The package's `@pontix/core` peer range must accept
   the core the image carries (the one thing a connector takes from the image);
   otherwise the answer is "this needs a new image".
6. **Pinned libraries.** The image has no copy of any library a connector uses,
   so a connector brings its own,
   pinned in `pontix-deps.json` inside the tarball checks 1 to 4 already
   verified (`pnpm pack:deps` writes it and the release workflow runs it before
   packing; see `docs/releasing.md`). The manifest must be for that package
   and version, pin exactly what the package's `dependencies` declare, hold
   exact versions only, list a closed closure with no orphan, and stay within
   200 packages. Each entry is fetched from the registry's origin with the
   usual timeout and size limits, its sha512 compared with the manifest, and
   its own `package.json` checked: no `preinstall`, `install` or
   `postinstall` script and no `binding.gyp`. The libraries are laid out
   pnpm-style under `node_modules/.pontix-deps/<name>@<version>`, so two
   versions of one library coexist, and only the connector's own dependencies
   are linked at the top of its `node_modules`. The refusal codes are
   `deps_manifest_missing`, `deps_manifest_invalid`, `deps_not_covered`,
   `dependency_script` and `dependency_native`, besides `integrity_mismatch`,
   `network` and `too_large`.
7. **No code runs at install.** `npm` is not used and no lifecycle script runs.
   There is no second copy of `@pontix/core`: the version directory links the
   image's own.

`active.json` is then rewritten atomically (temp file and rename), keeping every
other id, and the version it replaced becomes the one `previous.json` keeps (the
one kept before it is deleted). **Uninstall** removes the id from `active.json`
and drops the kept version; the active version directory stays, because the running
server may still be using it until it lets go. **Back to the previous version**
swaps the two files and stamps the version it leaves. **Cleanup**, at the next start, deletes version directories
neither file references, and interrupted temp directories.
Installing a version whose directory already exists does not skip the checks: its manifest is
checked again against the current image (peer range, pinned libraries) and its
core link is re-pointed at the image's; a directory whose libraries are missing is
built again, not reused. If the signature verifier cannot be loaded the install is refused
(`verifier_unavailable`); an unwritable trust root cache is refused as `io`.

**Trust model.** Turning this on means whoever holds the panel passphrase can
change which official, provenance-verified connector version runs in the
container, and which official connectors run at all, without a new image: the image
ships none. The signature chain guarantees that code came
from this project's release workflow on `main`; it does not say the code is
harmless, and it is only as strong as that workflow and the npm account behind
it. Installs run one at a time, and only the panel ever writes the layer. Set
`PONTIX_PANEL_MODULE_UPDATES=false` to stop all of it, which also means no
connector can be installed.

## Credentials, typed here instead of in a file

Set one variable and manage the rest through the panel:

```sh
openssl rand -hex 32 > ~/.config/pontix.key
chmod 600 ~/.config/pontix.key
```

Then point both processes at that one file — the panel with
`PONTIX_SECRET_KEY_FILE`, `pontix serve` with `--secret-key-file` or the same
variable. When neither the variable nor a key file is given, the panel and every
`pontix` command use `~/.config/pontix.key` if it exists, so a plain terminal
finds it without exporting anything. `PONTIX_SECRET_KEY` still works and holds the key directly; the file
exists because two processes need it. `serve` is spawned by an MCP client and
the panel is started by hand, so a variable means the same sixty-four characters
written into two configurations, and the failure when they drift apart is a
store that saves correctly and cannot be read back.

Two rules the code enforces rather than documents:

- **Both set and disagreeing is refused.** Whichever won, the other set of
  stored credentials would become unreadable, and nothing would say why.
- **A key file in the same directory as the store is refused.** That directory
  is what gets backed up and synced as a unit. A key beside the file it protects
  is not a weaker version of the claim below — it is the absence of it.

Values are encrypted with AES-256-GCM into `~/.config/pontix/secrets.json`
(mode `0600`), and `pontix serve` reads them with the same key. **The store is
consulted before the environment**, so anything already set as a variable keeps
working untouched — there is no migration and no day where both exist and
nobody knows which applies.

Adding a connector then adds **no variables at all**.

### Connecting a connector that asks questions

A connector whose sign-in needs you (Telegram: a notice to accept, a QR to
scan, a two-step password) gets a **Connect** button in its row. The panel runs
`pontix login <id> --io=json` on its host, with the same store and key it uses
everywhere else, and the row shows each step: text (addresses in it are links),
Accept/Decline, an input (a password box when the answer is secret), and the QR
as an image. Fields the login produces, such as Telegram's session, show only
whether they are set; there is nothing to type.

Behind the sign-in and the same CSRF header as every other write:

| Route | Does |
| --- | --- |
| `POST /api/modules/:id/interactive-login` | Starts a login (body may name an `account` and the page's `locale`, `en` or `es`, which becomes `--lang`); `409` if that account already has one running (naming it as `session` when this panel session started it, so the page can resume it). Answers `{ "session": "<id>" }`. |
| `GET /api/login-sessions/:sid/events?after=<n>` | The events after `n` and `{ "done": bool }`. The page polls this once a second; `pending` names the question waiting. |
| `GET /api/login-sessions/:sid/qr?seq=<n>` | The QR of event `n` as an SVG, rendered here, never cached. |
| `POST /api/login-sessions/:sid/answer` | `{ "id", "value" }` for the question being asked; written to the child's stdin and never echoed or logged. |
| `POST /api/login-sessions/:sid/cancel` | Ends it; nothing is stored. |

A session belongs to the panel session that started it: another one gets a 404. It is killed after 10 minutes, a finished one stays readable for 2
minutes, and every child is killed when the panel stops, SIGINT and SIGTERM included. A refreshed QR replaces the previous one, which then 404s. The QR carries a login
token, so it is served only to a signed-in session.

### When a site asks you to confirm you are human

Some sites show the Pontix browser a CAPTCHA-style box (Cloudflare Turnstile,
say) because it is automated. A connector that declares `humanCheck` (see the
adapter guide) then fails with `human_check_required`, and its row shows a notice
with **Confirm you're human**. Press it: a window with the Pontix browser opens
on the site's check page, and you **tick the box yourself, once**. The panel
only watches for the cookie the site sets when you pass; it never clicks, types
or fills anything in the page. When the cookie is there the panel closes the
page and the window, redraws the list and the notice goes away. If the box is
not ticked within 5 minutes (`CHECK_TIMEOUT_MS` in `src/human-check.ts`), or you close the page, the check ends and nothing
changes; press the button again when you are ready.

It needs the browser service (`PONTIX_LOGIN_CDP_URL`, the Docker `browser`
container): without it the button answers that it is not set up. The check runs
in the browser's default window, the same one the connector's calls use, so the
cookie you earn is the one they need. That window's profile is kept in memory
only, so **a restart of the browser container asks you again**.

Behind the sign-in and the same CSRF header as every other write:

| Route | Does |
| --- | --- |
| `POST /api/modules/:id/human-check` | Starts the check. `404` for an unknown connector, `400` (`no_human_check`) when it declares none, `409` (`check_in_progress`) while one runs, `501` (`not_supported`) without `PONTIX_LOGIN_CDP_URL`. Answers `{ "session": "<id>" }`. |
| `GET /api/human-checks/:sid` | `{ "state": "running" \| "done" \| "failed" \| "timeout" \| "cancelled", "message"? }`. The page polls it once a second. A session belongs to the panel session that started it. |

`GET /api/modules` marks a connector `humanCheckNeeded` when its latest call
failed with `human_check_required` and nothing has succeeded, or been passed,
since.

### What this protects, precisely

A copy of that file — in a backup, on a disk somebody kept, in a folder syncing
somewhere it should not — is useless without the key, which lives in the
environment and not beside it.

**It does not protect a compromised host.** `pontix serve` is started by an MCP
client with nobody present, so the key must be readable without a human, so
anyone who can read the process's environment can read it. No design that starts
unattended avoids that, and calling this "encrypted" is only honest alongside
saying so.

### What follows from the panel holding credentials

- **`PONTIX_PANEL_NO_AUTH` stops working.** Serving open was acceptable because
  the panel held nothing worth taking; a panel that can write somebody's
  supermarket password has no version of that argument left. Setting both
  refuses to start, on loopback included.
- A box is **never pre-filled**. The panel does not read a stored value back, so
  there is nothing to put in it and nothing that can be read off the page.
- A response never echoes what was just saved — that would put it in a
  browser's history and a proxy's log.
- Only fields the connector **declared** can be written.
- Clearing a stored box forgets that value; leaving it empty keeps it.

Without `PONTIX_SECRET_KEY` the panel shows no boxes at all and says where
credentials come from instead — offering a form that goes nowhere is how
somebody believes a password is stored when it is not.

## The Files view

One folder, two directions. A connector can store a file for you to download (a
Telegram attachment), and you can hand a connector a file to read or edit with
your AI (a CV, say). The **Files** pane lists both, grouped by connector and
account, with size, when it was added and when it will be deleted, and lets you
download or delete any of them.

- **Download** is the same `/files/<area>/<ref>` route behind your session that
  connectors' links use, always as an attachment with a locked-down header set,
  so nothing you or a connector stored is ever rendered in the browser. An upload
  is `/files/<area>/uploads/<ref>`.
- **Upload.** Pick a connector (or one of its accounts) and a file. The browser
  streams it to `POST /api/files/<area>/uploads` and the panel streams it to
  disk: it is never held in memory whole, and the per-file cap
  (`PONTIX_FILES_MAX_BYTES`) and the store's total cap
  (`PONTIX_FILES_MAX_TOTAL_BYTES`) are enforced on the bytes as they arrive, so a
  client that lies about its size gains nothing. The name is cleaned the way a
  connector's file name is, and is only ever a label. It needs your session and
  the CSRF header like any change, only an installed connector's area is
  accepted, and a symlink anywhere in the path refuses the upload.
- **Where it goes, and why it is not swept.** `<area>/uploads/<ref>/{blob,meta.json}`,
  beside the files a connector stored (`<area>/<ref>/...`). The retention sweep
  only walks folders named like a ref (32 hex characters) and `uploads` is not
  one, so what you upload is never expired by `PONTIX_FILES_TTL_DAYS`: it stays
  until you delete it. It does count toward the total cap.
- **Delete** is `DELETE /api/files/<area>/<ref>` (or `.../<area>/uploads/<ref>`),
  with the same session and CSRF rules. You can also delete what a connector that
  is no longer installed left behind.
- **What a connector can do with an upload.** Read it, and only its own area's:
  `context.files.list()` and `context.files.open(ref)` (see the adapter guide).
  It cannot write, rename or delete an upload, and no connector uses this yet:
  each one that does will say so in its tool descriptions.

### Choosing the folder

The pane shows the folder in use, read-only. It does not change it, on purpose:
the server (the MCP process) and the panel are two processes that must see the
same directory, both read it from `PONTIX_FILES_DIR` when they start, and a
button on a page could change neither of them without a restart of both. So the
folder is an operator setting, like the port.

To keep the files in a host folder in Docker, mount it over `/data/files`
(compose.yaml has the line, commented out). The folder must exist and be
writable by uid 1000; the entrypoint sets it to mode 0700. To use another path
inside the container, mount it there and set `PONTIX_FILES_DIR` to that path.
Outside Docker, set `PONTIX_FILES_DIR` for both `pontix serve` and the panel.

Per-area limits are not offered: the caps are global, and a connector's share is
whatever you leave in its area.

## Several accounts of one service

Each connector shows one section per account: its name, a *primary* badge on the
first, its fields, and its own Save, Test the connection and Sign in buttons.
Everything the panel does for an account is scoped to that section.

- **Add account** takes a name (lowercase letters and digits, starting with a
  letter, up to 24). The name is only a form until you save a credential for it:
  an account exists once one value is stored, and Remove forgets every stored
  value of it. The primary account cannot be removed, but **Rename** gives it a
  name other than `default`, which is reserved as the old name of the primary; that writes `accounts.json` and moves no secret.
- **It needs the credential store.** Adding, removing and renaming are credential
  writes and take the same front door: without `PONTIX_SECRET_KEY` the panel
  shows no boxes and no account controls, and the API answers 501.
  `PONTIX_PANEL_NO_AUTH` cannot be combined with a store, so an open panel
  manages no accounts either.
- **Accounts that exist only in the environment file** (suffixed variables such
  as `PONTIX_WALLAPOP_REFRESH_TOKEN__WORK`) are listed, and their fields say
  they come from the environment. The panel does not edit that file, so Remove
  refuses them with a message naming the variables to delete there. If an account
  has both stored and environment fields, Remove forgets the stored ones and says
  which variables remain.
- Every declared field is per account, an OAuth client id included. The primary
  account's sign-in and another account's sign-in can be in flight at the same
  time; two for the same account cannot. An OAuth callback stores its token under
  the account the sign-in began for, even if the primary is renamed meanwhile.
- The account travels as an optional `account` field in the JSON body of the
  credentials, check, login and OAuth start requests; omitted, or the primary's
  own name, means the primary. The account routes are
  `POST /api/modules/:id/accounts`, `.../accounts/remove` and
  `.../accounts/primary`.

## Allowing and blocking tools

Each connector's page has a tools table of two columns: the tool (its name, what
kind it is and its description) and its **Access** (its state and every control).
On a narrow screen each row becomes one block with the controls under the text.
The state is the server's answer, not a guess: it says "Available" only when the
tool is not blocked, its write is allowed if it writes, and its use of other
people's data is allowed if it returns any (also when `--allow-third-party-data`
opens it). The Access column is the editor for the `permissions` key of `panel.json` (the rules themselves are
described in [architecture](../../docs/architecture.md#permissions-permissions-in-paneljson)).

- **Block and Unblock** work for any tool, with no confirmation. With several
  accounts a selector above the table chooses what the controls are about: "All
  accounts" (a block with no account in it) or one account (a block that names
  it). With one account there is no selector and a block covers everything.
- **Allow changes** is for a write tool that nothing opens yet. It opens a dialog that
  names the tool, the account and the tool's own description, and says the AI will
  be able to run it and it may change or delete data in that account. Only its
  confirm button saves a grant, for that one tool and that one account. With
  several accounts and "All accounts" chosen there is no Allow, only a hint to
  choose an account; there is no "allow all writes" anywhere. **Remove permission to change** takes a
  grant back in one click.
- **Allow other people's data** sits in the same cell, for a tool that returns
  such data (see below); the state says "Off: it returns other people's data and
  you have not allowed it yet" until you do. When a single rule blocks a tool
  that this page did not add, the cell names it; with several it points to the list.
- A write opened by the server's `--allow-writes` flag (read from `status.json`) is
  said to be, and can be blocked but not revoked here. The panel matches it the way
  the server does, against the primary's name the server reported when it started.
  If a running server does not report the flag at all, a write tool says "Not
  known" instead of "Off", and unblocking it warns as if the flag might open it.
- **Quick blocks** add or remove the rule for all writes, all tools that return
  other people's data, or all reads, for the chosen account or for all.
- **Rules** lists every rule and grant of the connector in words, hand-written
  ones included, each with **Remove**. Taking a block off asks first when that
  would let a write run again because a grant or the flag opens it: nothing here
  opens a write without saying so. A rule that names a tool the connector does not
  have is marked as matching nothing (the server logs it too).
- When a connector's rules (or the whole `permissions` value) cannot be parsed,
  the connector is blocked on the server, and the page says so and that the
  `permissions` entry of `panel.json` has to be fixed by hand. It offers no
  control and refuses edits until then; what could not be parsed is never
  rewritten or dropped. A grants list that is not a list also turns the controls
  off, without blocking.

`POST /api/modules/:id/permissions` (session and CSRF header, like `consent`)
makes one change: `{ "op": "addDeny" | "removeDeny", "access"?, "tool"?, "account"? }`
or `{ "op": "addGrant", "tool", "account", "confirmed": true }` /
`{ "op": "removeGrant", "tool", "account" }`. A grant needs `confirmed: true`, an
installed write tool and an existing account, and the server dates it
(`confirmedAt`); the primary is stored as `@primary`, however it is named in the
request. A block may only name an installed tool (its own name) and an existing
account. Removal matches exactly one stored rule by value, whatever it names
(404 `no_such_rule`, 409 `ambiguous_rule`); adding what is already there changes
nothing. Everything else in the file is kept as it is. `GET /api/modules` gives
each module `permissions` (`state`, `rules` with what removing each would let
through, `grants`) and each tool `access`: per account, whether it is blocked and
whether a grant or the flag opens it. They are computed with the same functions
`pontix serve` decides with (`@pontix/core`'s `tool-permissions`), and a contract
test (`permissions-contract.test.ts`) compares them with the engine.

## Changing a password or a switch does not need a restart

A running `pontix serve` watches the credential store and picks up a change
within a couple of seconds. The module stays registered and its tools do not
change — only the session behind them — so **nothing happens at the MCP
protocol level and the client never needs to know**. Editing a field in a web
page is a strange reason to restart an AI client, and now it is not one.

What it does before swapping: logs in with the new credentials and runs the
connector's healthcheck. **A failed reload changes nothing.** A typo must not
take down a connector that was answering questions a second ago, so the working
session stays and the reason is logged. Press *Test the connection* to see it.

Each account is reloaded on its own, and only when its own stored values
changed: a new password for one account, or naming the primary, logs nobody else
in again. A reload that failed for a reason that can pass by itself (network, a
timeout, a 5xx) is retried with growing gaps, from 4 seconds up to 5 minutes,
for a bounded number of tries. A refusal (a wrong password) is not retried at
all: it would only be another login upstream every few minutes. Either way the
account's status carries the reason, and the next change to its credentials
tries again. An account added or removed in the panel is started or stopped the
same way.

Two things go with the swap. Cached answers are emptied, because they were
fetched as whoever was signed in before and changing a password is exactly when
that changes. The rate limiter is **not** replaced, because politeness is owed
to the service rather than to a session — otherwise editing a password would be
a way to spend the budget twice.

**Switching a connector on or off does not need one either.** A running
`pontix serve` follows the panel's switches within a few seconds: enabling an
installed connector starts it and its tools appear, disabling one removes them,
and the client is told through `tools/list_changed` without reconnecting. A call
already running when its connector is switched off finishes first. Switching
every connector off leaves only `pontix_status` rather than refusing to start.

**Installing, updating or removing an adapter package still needs a restart**,
and so does changing `--allow-writes`. Blocks and write grants made in the panel
do not (see "Allowing and blocking tools"), and neither does third-party data: a tool that
returns other people's data stays unregistered until you press **Allow other people's data** beside
it, and registers within seconds. The panel stores the kinds the tool declares
at that moment in `panel.json`; if an update adds a kind the tool shows "needs your
permission again" and is withdrawn until you allow it again. **Remove permission for other people's data** removes it
the same way. Starting `pontix serve` with `--allow-third-party-data` allows
every tool instead. A server
started with modules named (`pontix serve <module>`) serves exactly those and
does not follow the panel.

## Tool descriptions are the adapter's own words

The Tools table shows each tool's first sentence, with the whole description on
hover. There is no separate short label, on purpose: a second field would be one
more thing to keep in step with the description a model actually reads, and it
would drift.

A tool carries two: `description`, written for a model and always English —
that one is the contract — and optional `descriptions` by locale, written for a
person. The panel prefers the reader's language and **falls back to the English
one** when the adapter has not written it: a sentence in the wrong language
beats a blank cell, and the panel has no business inventing a translation for
somebody else's tool.

A translation cannot change what a tool promises, only how it is explained. That
separation is the whole reason for two fields rather than one — a wrong
translation is a bad label, never a bad contract.

## Language

The panel follows the browser's language, falls back to English, and remembers
whatever the reader picks in the sidebar. English and Spanish today.

Adding a language means one entry in `src/web/i18n.ts`. The table is typed
`Record<Locale, Strings>`, so a missing key is a compile error rather than a
blank label; tests additionally reject an empty string and a translation whose
placeholders differ from English.

Copy is authored in English first. The panel's messages are user-facing, so
translations are neutral and professional rather than regional.

## Connector artwork

Each connector's manifest says where its service's own icon lives
(`pontix.icon`, an `https:` URL). The first time the panel lists a connector
that has no icon file, it downloads that URL once, as a browser fetches a
favicon, and keeps it in the icon directory as `<id>.png` (or `.ico`, `.webp`,
`.jpg`). The page shows the connector's lettering until the file exists, and the
download never delays an answer: it starts when the module list or the catalog
is read, and `GET /api/icons` waits at most 800 ms for downloads already under
way so the first load can usually show them. Otherwise the next load does.

Operator files win. To use your own artwork, drop a file named after the
connector id into the icon directory:

```
~/.config/pontix/icons/lupa.png
~/.config/pontix/icons/masmovil.svg
```

That is the directory outside Docker. With `compose.yaml` the icons are in the
`pontix-icons` volume; to use your own there, set `PONTIX_ICON_DIR` to a host
directory that uid 1000 can write to (`PONTIX_ICON_DIR=~/.config/pontix/icons`
if you used the previous default).

`svg`, `ico`, `png`, `webp`, `jpg` and `jpeg`, up to 512 KB. A file you place is
never replaced or shadowed by a download, whatever its extension. The panel
serves everything from its own origin — the CSP allows `img-src 'self'` and
nothing else — and a connector with no file falls back to its lettering.

What the downloader accepts, and refuses:

- The URL comes only from a manifest: an installed package's (via `pontix
  inspect`) or an official connector's `latest` manifest on npm. Nothing in a
  request chooses it.
- `https:` only; at most one redirect, and only to `https:`; three seconds in
  total; status `200`. No IP literals, `localhost` or credentials in the URL.
- PNG, ICO, WebP or JPEG only. The `Content-Type` and the file's first bytes must
  agree, and the body is abandoned as soon as it passes 512 KB. **No SVG**: a
  downloaded SVG would be served from the panel's origin and could carry script.
- The file is written aside and moved into place atomically.
- A failure is remembered in memory for an hour, then retried; a restart also
  retries.

To stop it, set `PONTIX_PANEL_UPDATE_CHECK=off`: the panel then makes no
outbound request at all, icon downloads included, and shows only the files you
supplied. In Docker the icon directory is a mounted volume and must be
**writable** for downloads to land; on a read-only mount the panel logs one line
and keeps showing lettering (operator-supplied files still work).

This repository ships **no** service artwork, on purpose. Drawing a mark by hand
produces a wrong logo, and committing someone else's mark here, or in an npm
package, would make a licensing decision on behalf of everyone who installs the
project. The panel fetches each service's own icon from that service's own site
instead.

## Offering the source

Pontix is AGPL-3.0, and the panel is a network service, so section 13 applies:
**if you serve a modified panel to anyone but yourself, the people using it must
be offered the source of your version.**

Set `PONTIX_PANEL_SOURCE_URL` to your own repository and the sidebar links it.
With nothing set the sidebar names the licence and offers no link — pointing at
somebody else's repository and calling it this version would be worse than
offering nothing.

Serving it unmodified to yourself alone triggers nothing.

## Exposing it

Behind TLS, with `PONTIX_PANEL_SECURE_COOKIES=true` and a real passphrase.
`PONTIX_PANEL_NO_AUTH` cannot be part of that setup — the panel will not let it
be.
