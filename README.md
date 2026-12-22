<p align="center"><img src="docs/logo.svg" width="96" alt=""></p>

# Pontix

A community catalog of MCP connectors for your own accounts — mostly on
services that never shipped an official API: marketplaces, supermarkets, local
tools. You bring your own credentials, the connectors run on your machine, and
your assistant gets a `mercadona_list_orders` tool instead of a browser tab.

The name comes from *pons, pontis*, the Latin for bridge: Pontix builds the span
between your own accounts and your assistant. The mark says the same thing: a
bridge from a square, a service with an API of its own, to a circle, the one
standard every assistant speaks.

> Status: **early.** The contract, the runtime and the authentication
> lifecycle are in place and tested, and the packages are published to npm
> under `@pontix`. Every connector listed below has been run against a live
> account; the date next to each is when its field names were last confirmed.
> Write tools exist in Google Calendar, Duin, Wallapop and Mercadona, and each
> stays off until it is allowed with `--allow-writes`.
> Playtomic is parked under `adapters/_parked`: its API now requires device
> attestation, so Pontix can no longer authenticate against it.

## Why this exists

MCP made it trivial to expose a tool to an assistant. It did nothing about the
hard part: most of the services you actually use every day have no API. Writing
the MCP plumbing takes an afternoon; keeping a connector alive against an
undocumented endpoint is the real, ongoing work — and it is work worth sharing.

That is still what the project is for, but the point is reaching *your own*
accounts from an assistant, and now and then the service does publish an API.
Google Calendar is one, and it is here for a reason other than convenience: the
value of several connectors in one process is composition. Your assistant can
read your next order from Mercadona and put it in your calendar, reading from one
service and acting in another, with no sync engine in between. A calendar is
somewhere to write to. Every connector before it only read. It is also the first
`official_api` connector, so what its documented schema changes about the
machinery built for undocumented ones is still being found out.

## MCP servers written by others

When a service already publishes an MCP server, you do not need a connector: add
it under **MCP servers** in the panel and its tools are served through the same
endpoint. The catalog has Dokploy, GitHub, Hostinger (DNS, Domains and VPS) and
Todoist, and any other server on npm can be added by hand, pinned to an exact
version and hash. Tools that do not declare themselves read-only stay off until
you confirm them. It is third-party code running on your machine and Pontix does
not sandbox it: read
[docs/mcp-servers.md](docs/mcp-servers.md) first.

## Architecture

```
packages/core          Adapter contract, auth lifecycle, HTTP client, rate limiting, cache
packages/mcp-runtime   Serves any number of modules from one process
packages/cli           `pontix serve` / `pontix inspect`
adapters/_template     Starting point for a new connector
adapters/_parked       Connectors kept but blocked upstream (see its README)
adapters/gcal          Google Calendar, official API, the write tools — field names confirmed 2026-11-11
adapters/mercadona     Supermarket orders, product search and cart (private API) — field names confirmed 2026-11-30
adapters/wallapop      Profile, search, listing detail and favourites (private API) — field names confirmed 2026-11-18
adapters/infojobs      Public job offers, search and detail (private API, anonymous) — field names confirmed 2026-12-06
adapters/renfe         Train timetables, stations, live delays and alerts (Renfe open data, CC BY 4.0) and one-way fares (the public sales site); anonymous; not your own trips, which need a login behind anti-bot — confirmed 2026-12-10
adapters/fuel          Fuel prices in Spain: the cheapest petrol, diesel and other fuels near a point or in a town, and one station's prices (Ministry open data, anonymous, read-only) — confirmed 2026-12-10
adapters/alsa          ALSA coach stations, journeys between two stations on a date with fares, and fare packages (public site read inside a real browser you configure, anonymous, read-only) — confirmed 2026-12-11
adapters/iryo          iryo train stations and journeys between two stations on a date with every fare (public site read inside a real browser you configure, anonymous, read-only; the owner passes the site's human check once, by hand) — confirmed 2026-12-11
adapters/trainline      Trainline stations and journeys between two stations on a date, comparing Renfe, iryo, Ouigo and other carriers with every fare (public site read inside a real browser you configure, anonymous, read-only; the owner passes the site's human check by hand when it appears) — confirmed 2026-12-12
adapters/idealista      Homes for rent or for sale in a place, with price, size and bedroom filters, and one listing (public site read inside a real browser you configure, anonymous, read-only; the owner passes the site's human check by hand when it appears) — confirmed 2026-12-12
adapters/fotocasa       Homes for rent or for sale in a place, with price, size and room filters, and one listing (public site read over plain HTTP, no browser, anonymous, read-only) — confirmed 2026-12-13
adapters/tecnoempleo   IT job offers in Spain, with keyword, province, remote and experience filters, and one offer (public site read over plain HTTP, no browser, anonymous, read-only) — page shapes confirmed 2026-12-21
adapters/eures        Job vacancies across the EU and EEA from the European job mobility portal, with keyword, country, region, schedule, experience and recency filters, and one vacancy; recruiter contacts are never returned (the portal's public JSON API over plain HTTP, no browser, anonymous, read-only) — shapes confirmed 2026-12-22
adapters/indeed        Job offers on Indeed Spain, with keyword, place and recency filters (first page of results only), and one offer (public site read inside a real browser you configure, anonymous, read-only; the owner passes Cloudflare's human check by hand when it appears; robots/terms risk accepted by the owner for personal, low-volume use) — shapes confirmed 2026-12-22
adapters/glassdoor      Job offers on Glassdoor Spain, with keyword, city and recency filters (first page of results only), and one offer (public site read inside a real browser you configure, anonymous, read-only; the owner passes Cloudflare's human check by hand when it appears; robots/terms risk accepted by the owner for personal, low-volume use) — shapes confirmed 2026-12-22
adapters/woodpecker    Your own Woodpecker CI server: repos, pipelines, one pipeline in full, and why a build failed with the failing steps' last log lines, plus one write tool that restarts a pipeline and is off until you allow writes (official API, token from a browser sign-in) — field names confirmed 2026-12-19 against a live 3.16.0 server (read tools)
adapters/masmovil      Your own MásMóvil account: lines, data, minutes and SMS left, plan and add-ons, invoices and their PDFs (the web app's API read inside a real browser where you are signed in, read-only) — shapes of 6 endpoints confirmed 2026-12-14
adapters/datadis       Your own electricity data: supply points, contract, hourly consumption and maximum power (Datadis account, read-only) — field names from open-source clients, not yet confirmed live
adapters/lupa          Club Lupa supermarkets: products, stores, fresh offers (approximate prices), and your tickets and coupons with your own token (loyalty app API, read-only) — anonymous tools confirmed 2026-12-10
adapters/duin          Gym account (workouts, plans, exercise catalogue) — field names confirmed 2026-11-17
adapters/telegram      Your own chats, read-only (MTProto user API) — personal use, own risk, run live 2026-11-25
```

**[docs/connectors.md](docs/connectors.md) is the inventory**: what each
connector returns, which tools need an opt-in, and — the column that decides
whether to trust one — whether a live account has ever confirmed its field
names. These services publish no schema, so an unconfirmed connector has
plausible names and no evidence.

Pontix can also pass through the tools of a third-party MCP server, such as
Dokploy's, Sentry's or Brave Search's, with the tools you choose and write tools
off until you confirm them. Read [docs/mcp-servers.md](docs/mcp-servers.md) first: it is not a sandbox.

The split is the whole design. An adapter declares **what** it can do — tools,
inputs, credentials, source kind — and never imports the MCP SDK. The runtime
turns that declaration into a server. When an upstream service changes, one
adapter breaks and everything else keeps working.

Read [docs/architecture.md](docs/architecture.md) before adding anything. What is planned next is in the [roadmap](docs/roadmap.md).

## Quick start

You need Docker with Compose 2.23.1 or later (`docker compose version`): the
compose file inlines a config with `content`, which older versions reject. You do
not need a checkout or a terminal beyond `docker compose`.

The image is `ghcr.io/getpontix/pontix`, for linux/amd64 and linux/arm64. Tags:
`latest` and `X.Y.Z` (the image's own version, bumped by every release that
changes what it carries, and never pushed again with other content), plus
`sha-<commit>` for the commit it was built from. To build it yourself instead, clone the repository and run
`docker compose up -d --build`.

**1. Start it.** Download the compose file and start it. No `.env` file and no
variable is needed:

```bash
curl -O https://raw.githubusercontent.com/getpontix/pontix/main/compose.yaml
docker compose up -d
```

**2. Create your account.** The panel prints a one-time setup code in its log.
Read it, then open <http://localhost:7801> and enter the code with a username
and a password (at least 12 characters):

```bash
docker compose logs pontix
```

The code only proves you can read the server's log. It is new at every start and
stops working once the account exists.

Right after that the panel shows a two-step guide: pick connectors that need no
account (nothing installs until you press Install), then connect your AI and watch
it turn to "Connected". You can skip it at any time; it is shown only to a panel
you just set up.

Prefer a passphrase? Set `PONTIX_PANEL_PASSPHRASE` (at least 12 characters), in
the shell or in a `.env` file next to `compose.yaml`, and the panel signs in with
it instead; the passphrase takes precedence and account setup is off. The
session cookie follows the address you open the panel from, so
`PONTIX_PANEL_SECURE_COOKIES` is optional too: leave it unset, or set it to
`true` or `false` to force one.

**Forgot the password?** Set a new one. It asks for it twice, and nothing shows
while you type. No restart is needed; your connectors and their credentials are
not touched, and every open session has to sign in again:

```bash
docker compose exec pontix pontix-panel reset-password
```

It also tells you the username. If it says the account file cannot be used,
delete the file and restart: the panel asks for a new account with a new code
(the last one in the log; whoever can read the log can claim the panel until you
do):

```bash
docker compose exec pontix rm /data/state/owner.json
docker compose restart pontix
docker compose logs pontix
```

The variables are passed through by `compose.yaml` from the shell or `.env` only;
an `env_file:` on the service sets the container's environment but does not feed
that, and the pass-through lines would override it with an empty value. If you
prefer `env_file:`, delete the two `PONTIX_PANEL_PASSPHRASE` and
`PONTIX_PANEL_SECURE_COOKIES` lines under `environment:` and use it instead:

```yaml
    env_file: [pontix.env]   # PONTIX_PANEL_PASSPHRASE=...
```

**Behind a reverse proxy (TLS).** Give the panel and the MCP server each a proxy
host (they are separate ports) and set, for example:

```
PONTIX_PANEL_SECURE_COOKIES=true
PONTIX_MCP_PUBLIC_URL=https://pontix-mcp.example.com/mcp
PONTIX_HTTP_ALLOWED_HOSTS=pontix-mcp.example.com
```

The MCP server rejects any request whose `Host` header is not in
`PONTIX_HTTP_ALLOWED_HOSTS`. The list is comma-separated, each entry is compared
as an exact, case-sensitive string with the whole header, and the port is part of
the header only when the client's URL has one: `pontix-mcp.example.com` for
`https://pontix-mcp.example.com/mcp` (port 443), `pontix.lan:7800` for
`http://pontix.lan:7800/mcp`. List every form your clients use. Setting the
variable replaces the default (`localhost:7800`, `127.0.0.1:7800`, `[::1]:7800`),
so add those back if local clients still use them. `PONTIX_MCP_PUBLIC_URL` only
changes the address the panel shows in **Connect**; it opens nothing up. The
proxy must forward the `Host` the client used; the value in the list has to be
the one the proxy sends upstream.

**3. Set up the services.** In the panel, install the connectors you want from the catalogue (the image has
none; each is downloaded from npm and verified), switch them on, then sign in to
each service from its row. Mercadona and Wallapop sign in through a browser: the panel shows an
"Open the sign-in browser" link to <http://localhost:3000> (plain HTTP works only on the Docker host; for
another machine see the panel README), which opens already
signed in to a password Pontix generated for it, and you sign in there by hand.
Credentials are typed into the panel and stored encrypted in the
`pontix-data` volume; the key is generated for you.

**4. Connect your client.** Open **Connect** in the panel and copy the snippet
for your client. The token stays out of the client's config file wherever the
client allows it (Claude Code keeps it in your system keychain):

| Client | How it connects |
| --- | --- |
| Claude Code, Codex CLI, VS Code, Cursor | By URL: `http://localhost:7800/mcp` plus the bearer token |
| Claude Desktop | Through `mcp-remote`, which bridges its stdio to that URL (needs Node.js; the snippet is in the panel) |
| Claude.ai, ChatGPT web connectors | Not possible: they run in the vendor's cloud and cannot reach `localhost` |

On macOS the Claude Code command makes the system ask for "password data for new
item": paste the Pontix **token** there (not a password of your own), twice, and
expect nothing to show while you paste. Type `/mcp` in Claude Code to check that
`pontix` is connected.

Restart the client, then ask it for `pontix_status` to see which modules came up
and what each one still needs.

**Connectors come from npm, not from the image.** The image carries the engine
only (core, the CLI, the MCP runtime and the panel) and no connector, so a new
connector or a new connector version never needs a new image. In the panel, the
catalogue offers every official connector with an Install button, and an
installed one with a newer release has an Update button. Either puts that
official `@pontix/adapter-*` version into `/data/modules` (only after its npm
provenance verifies against this repository's release workflow) and the running
server picks it up, and an Uninstall removes it. An update keeps the version it
replaced, so a **Back to vX** button returns to it live with no download (and
goes forward again the same way); only that one earlier version is kept. A connector's third-party libraries come inside its
signed release, each pinned by version and integrity hash and checked on install;
a library with native code is refused. At start, the panel also installs, the same
verified way, any connector enabled in its config that the layer does not hold, so
**the first start of a fresh (or lost) volume needs network access** for each of those (a
failure is shown per connector and retried a few times; the rest start
regardless). A volume that already holds its connectors keeps working offline:
installed versions stay in `/data/modules` and are not fetched again. The panel
contacts `registry.npmjs.org` and `tuf-repo-cdn.sigstore.dev`;
`PONTIX_PANEL_MODULE_UPDATES=false` turns it off, and then no connector can be
installed at all. Details: [panel README](packages/panel/README.md#container-updates-how-a-connector-is-verified-before-it-runs).

**Upgrading from an image that baked its connectors.** A deployment that never
recorded which connectors are enabled (no `panel.json`) used to serve everything
the image carried. On the new image its layer is empty, so it comes back with no
connectors and you install them from the panel's catalogue; the panel records an
initial choice at that first start (every connector the layer holds then is
enabled; none on a fresh volume), so what you install later starts switched off
until you enable it. One that did record a choice reinstalls its enabled
connectors by itself at start (needs network; see above). Credentials and
settings stay in the volume.

**Updating.** `docker compose pull && docker compose up -d`. Your data lives in
the volume and is kept. `compose.yaml` follows `latest`; to control when you
update, pin `image: ghcr.io/getpontix/pontix:X.Y.Z` (or `@sha256:<digest>`, from
`docker buildx imagetools inspect ghcr.io/getpontix/pontix:X.Y.Z`) and change it
on purpose. The sign-in browser image is pinned by tag and digest in
`compose.yaml`; how to bump it is in the
[panel README](packages/panel/README.md#updating-the-images). Ports, token and the
sign-in browser: [panel README](packages/panel/README.md#docker).

### Without Docker

The panel is only available in Docker or from source. Without it you configure
credentials in an env file and your client starts `pontix serve` itself.

**From npm.** Install the CLI and the connectors you want (Node.js 20.12 or later):

```bash
npm install -g @pontix/cli @pontix/adapter-gcal @pontix/adapter-mercadona
pontix --version
pontix inspect --summary     # one line per module: version, install, what it needs
```

Use **npm** for a global install, not `pnpm add -g`: pnpm isolates every global
package in a directory of its own, so the CLI could not find the connectors
installed beside it. Add a connector later with `npm install -g
@pontix/adapter-<service>`. The connectors are `@pontix/adapter-gcal`,
`-alsa`, `-datadis`, `-duin`, `-eures`, `-fotocasa`, `-fuel`, `-glassdoor`, `-idealista`, `-indeed`, `-infojobs`, `-iryo`, `-lupa`, `-masmovil`, `-mercadona`, `-renfe`, `-tecnoempleo`, `-telegram`, `-trainline`, `-wallapop` and `-woodpecker`.

`npm install -g` as a normal user fails with a permissions error when npm's
prefix is a system directory. Do not use `sudo`; give npm a prefix of your own:

```bash
npm config set prefix ~/.npm-global
echo 'export PATH="$HOME/.npm-global/bin:$PATH"' >> ~/.profile   # or ~/.zshrc; open a new shell
```

or install Node with [nvm](https://github.com/nvm-sh/nvm), whose global
packages are already yours. An MCP client does not read your shell's startup
files, so it may not find `pontix`: put the absolute path `which pontix` prints
in the client's `command`.

**Credentials.** Copy the template, fill in only the modules you use, and
name it in `--env-file`:

```bash
curl -o pontix.env https://raw.githubusercontent.com/getpontix/pontix/main/.env.example
```

**Credentials that a sign-in produces, without the panel.** `pontix login
<module>` stores what a sign-in returns in the encrypted credential store, which
needs a key. The key lives in a file **outside** `~/.config/pontix/`, which is
where the store is backed up (`pontix` refuses a key file in that directory):

```bash
openssl rand -hex 32 > ~/.config/pontix.key && chmod 600 ~/.config/pontix.key
pontix login mercadona                       # finds ~/.config/pontix.key by itself
```

With the key at `~/.config/pontix.key` and the store at its default
`~/.config/pontix/secrets.json`, nothing needs naming and `pontix serve`
reads the same store. To keep them elsewhere, name them the same way on every
command (the flags, or `PONTIX_SECRET_KEY_FILE` and `PONTIX_SECRETS_FILE`):

```bash
pontix login mercadona --secrets-file ~/pontix/secrets.json --secret-key-file ~/pontix/secret.key
pontix serve --secrets-file ~/pontix/secrets.json --secret-key-file ~/pontix/secret.key
```

The store is created by the first `login`. What is in the store is read before
the env file, so both work together.

**Which logins need a browser.** `pontix login mercadona` and `pontix login
wallapop` drive a real browser: install `playwright-core` (`npm install -g
playwright-core`) and have Google Chrome, or set `PONTIX_LOGIN_BROWSER` to a
Chromium or Chrome executable. Pontix installs neither, on purpose.
`pontix login telegram` runs in the terminal and needs no browser. `duin` takes
an email and a password, `datadis` a NIF and a password, and `alsa`, `iryo`, `trainline`, `idealista`, `indeed`, `glassdoor` and `masmovil` (which need a real browser instead; `masmovil` reads the account you signed in to in it), `infojobs`, `renfe`, `fotocasa`, `tecnoempleo` and `eures` (plain HTTP, no browser) and `fuel` need no credential at all (`lupa`
needs none either, except a sign-in for its ticket and coupon tools: `pontix login lupa`). `woodpecker` asks for the address of your own server and signs in to it in the same browser (`pontix login woodpecker`). `pontix login
gcal` needs no `playwright-core` either: it prints a Google address, you approve
it in any browser, and Google sends you back to a one-shot listener on
`127.0.0.1` that Pontix runs for that command. It reads the client id and secret
from `PONTIX_GCAL_CLIENT_ID` and `PONTIX_GCAL_CLIENT_SECRET` (or `--env-file`), or
from the credential store, and stores the refresh token in the store. Create the OAuth client as a Google **Desktop app**, which
accepts any loopback port; for a **Web application** client, register
`http://127.0.0.1:<port>/oauth/callback` and run `pontix login gcal --port <port>`
(see [adapters/gcal](adapters/gcal/README.md#getting-a-refresh-token)). The panel's
"Sign in with Google" still works too.

Then point your MCP client at Pontix, **one entry, every module**:

```json
{
  "mcpServers": {
    "pontix": {
      "command": "pontix",
      "args": ["serve", "--env-file", "/absolute/path/pontix.env"]
    }
  }
}
```

**First success.** Before wiring the client, ask one module whether its login
works. `check` signs in once, calls no tool and reads no data, and exits non-zero
when the module cannot be used (the verdict is the JSON it prints):

```bash
pontix check mercadona --env-file pontix.env
```

Then restart the client and ask it for `pontix_status`: it lists every module
and whether it came up, with the reason when it did not.

`serve` with no module named loads the modules you enabled in the control panel,
or every module installed if you have never used it. Switching a module on or
off in the panel applies to a running server within seconds; installing or
updating one needs a restart. Tools stay namespaced by module:
`mercadona_list_orders`, `gcal_list_events`.

There is no `env` block, so credentials never enter a synced file, and the file
must be named: an implicit `.env` in whatever directory you run from could
redirect where a login carrying your credentials goes. Startup is tolerant: a
module you have not configured goes unavailable on its own and the rest keep
serving, even when none starts, in which case the server stays up with
`pontix_status` alone and says why on stderr. Ask `pontix_status` which came up,
and name modules to narrow it (`pontix serve mercadona`) when debugging one.

**From source, for contributors.** In a checkout:

```bash
pnpm install
pnpm build
```

Then use `pontix` exactly as above. See [CONTRIBUTING.md](CONTRIBUTING.md).

### Over HTTP, for clients that are not a local child process

The Docker image already serves this on port 7800. Outside Docker:

```bash
pontix serve --http                    # loopback, no token needed
```

```
streamable HTTP  /mcp      current MCP clients, and what Alexa+ asks for
server-sent      /sse      what Home Assistant's MCP integration speaks
REST             /api/v1   the same tools for scripts, with API tokens
liveness         /health   no credential, so a tunnel can check it
```

Two transports because the clients worth reaching disagree, and dropping either
means not working with something. Modules start **once**: every connected client
gets its own server but they share the sessions, limiters and caches, so a
second client costs a map entry rather than another login.

**Anything that is not loopback needs a token.** Over stdio the parent process
is the boundary; over HTTP there is none, and whatever reaches the port can read
the accounts these connectors are logged into. `pontix serve --http --http-host
0.0.0.0` refuses to start and exits non-zero until `PONTIX_HTTP_TOKEN` is set.

| | |
| --- | --- |
| `PONTIX_HTTP_TOKEN` | Bearer token. Required off loopback, ≥24 characters. |
| `PONTIX_HTTP_HOST` / `--http-host` | `127.0.0.1` |
| `PONTIX_HTTP_PORT` / `--http-port` | `7800` |
| `PONTIX_API_TOKENS_FILE` | Where the REST API's tokens are kept. `api-tokens.json` beside `panel.json` by default. |
| `PONTIX_HTTP_ALLOWED_HOSTS` | Comma-separated `Host` header values to answer to, each an exact, case-sensitive match against the whole header (`pontix.example.com` on port 443, `pontix.lan:7800` with an explicit port). **Set this behind a proxy or a tunnel**, where the Host a client sends is the external name and never matches the bound address. Replaces the loopback defaults. |

Host and origin are checked by default, resolved from what is actually
listening: without it, a page in a browser on the same network can be pointed
at this hub as if it were the page's own origin.

**REST.** The same tools are available as `/api/v1` for anything that does not
speak MCP. Make a token in the panel (Connect, API access) or with
`TOKEN=$(pontix tokens create --name scripts --module fuel)`, then
`curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:7800/api/v1/tools`. It
has its own tokens (never the MCP one), each limited to the modules, tools and
accounts you choose, read-only unless you say otherwise, with an OpenAPI
document per token. See [docs/rest-api.md](docs/rest-api.md).

### One shared server for every client on this machine

The Docker setup above is already this: one server, every client points at it.
Without Docker, over stdio, every MCP client session starts its own `pontix serve`,
and each logs in to every connector on startup. That is usually fine, but a connector
that allows **one connection per account** (it declares `exclusiveSession`)
is then usable from one client at a time; the others report it as in use. Run
one shared server instead and point every client at it.

On macOS, a LaunchAgent keeps it running and restarts it if it stops. Save as
`~/Library/LaunchAgents/dev.pontix.serve.plist`, with your own paths and
flags:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>dev.pontix.serve</string>
  <key>ProgramArguments</key>
  <array>
    <string>/absolute/path/to/node</string>
    <string>/absolute/path/to/pontix/packages/cli/dist/index.js</string>
    <string>serve</string>
    <string>--http</string>
    <string>--env-file</string><string>/Users/you/.config/pontix/pontix.env</string>
    <string>--secret-key-file</string><string>/Users/you/.config/pontix.key</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/Users/you/.config/pontix/serve.log</string>
  <key>StandardErrorPath</key><string>/Users/you/.config/pontix/serve.log</string>
</dict>
</plist>
```

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.pontix.serve.plist
curl -s http://127.0.0.1:7800/health            # {"ok":true,"modules":N}
launchctl kickstart -k gui/$(id -u)/dev.pontix.serve   # after rebuilding or changing flags
```

Then replace the client's stdio entry with the URL. For Claude Code, in
`~/.claude.json` (or `$CLAUDE_CONFIG_DIR/.claude.json`), keep a backup first:

```json
"pontix": { "type": "http", "url": "http://127.0.0.1:7800/mcp" }
```

Sessions already open keep their own stdio server until they restart. Flags
such as `--allow-writes` now belong to the LaunchAgent, not to the client entry.

## Several accounts of one service

One connector can serve several accounts of the same service (two Wallapop
accounts, a personal and a work calendar) from the same server. Each account has
a name: lowercase letters and digits, starting with a letter, up to 24
(`personal`, `work`, `maria`).

- **The primary account** is the one configured exactly as before, with the same
  stored fields and the same variables, so an existing setup changes nothing. It
  is called `principal` until you name it (`pontix accounts primary wallapop
  personal`, or Rename in the panel); that only changes a label in
  `accounts.json`, no secret moves. A call that names no account uses it, and `default`, its old name, still
  means it (unless an account really called `default` exists), so existing agents
  and scripts keep working. New accounts cannot be called `default`.
- **Another account** is added in the panel (Add account) or with
  `pontix login wallapop --account work`, or by suffixing the variables:
  `PONTIX_WALLAPOP_REFRESH_TOKEN__WORK`. Every declared field is per account,
  base URLs and client ids included, with no fallback to the primary's value.
- **Tools do not change.** Each one gains an optional `account` argument;
  `wallapop_get_profile` with `{"account": "work"}` answers for that account. An
  unknown name is an error that lists the known ones.
- **Writes are granted per account**: `--allow-writes=wallapop` lets every
  account write, `--allow-writes=wallapop:work` only that one, and
  `--allow-writes=wallapop_add_favorite:work` one tool of one account.
- **Blocks and panel grants** live in `panel.json`, under `permissions`, and apply
  without a restart: `{"wallapop": {"deny": [{"access": "write", "account": "work"}]}}`
  blocks writes on `work` even if `--allow-writes` opens them, and
  `"allowWrites": [{"tool": "add_favorite", "account": "@primary"}]` opens one
  write tool for the primary account. A rule that cannot be read blocks. The panel
  edits both too: Block, Unblock and Allow (after a confirmation, for one tool of
  one account) in each connector's tools table.
  See the [CLI](packages/cli/README.md#blocking-and-granting-from-paneljson).
- Accounts share their connector's rate limiter, since they reach the same
  service from the same machine.

`pontix accounts list <module>` shows what `serve` will serve. Details:
[CLI](packages/cli/README.md#several-accounts-of-one-service),
[panel](packages/panel/README.md#several-accounts-of-one-service),
[architecture](docs/architecture.md#several-accounts-of-one-module).

## Rules of the project

1. **Read-only by default.** Write-capable tools stay unregistered unless the
   operator passes `--allow-writes`. One tool is behind it today,
   `gcal_create_event`. The flag takes three forms: bare, which allows every
   write tool; a module id, `--allow-writes=gcal`; or one tool,
   `--allow-writes=gcal_create_event`. Either may end in `:account` to grant one
   account only (`--allow-writes=gcal:work`). A grant naming a different module
   does not register it.
2. **Other people's data is declared, and off by default.** A tool that can
   return anything about anyone but you says so, names the kinds, and stays
   unregistered until you allow that tool in the panel (or start with
   `--allow-third-party-data`, which allows every tool). What a tool returns goes to
   your model provider, and a third party's name cannot be taken back.
3. **Your credentials, your machine.** Nothing is committed, proxied, or
   shared between adapters. Either as environment variables, or typed into the
   control panel and encrypted with one key you hold — kept in a file both the
   panel and the server read, and never in the directory it protects. With no
   key named, `pontix` looks for `~/.config/pontix.key`. The store
   is read first, so both work and neither needs migrating.
4. **Polite by construction.** Every request goes through a rate limiter, one
   per module, so one busy connector cannot spend another's budget.
5. **Honest labelling.** Each adapter declares its `sourceKind`, so users know
   whether they are on a documented API or an undocumented one.
6. **Personal use.** Not a scraping platform, not a data resale pipeline. See
   [docs/legal.md](docs/legal.md).

## Contributing

New connectors are welcome — start from `adapters/_template` and follow
[docs/adapter-guide.md](docs/adapter-guide.md). Sign off your commits
(`git commit -s`); [CONTRIBUTING.md](CONTRIBUTING.md) says why and how. Maintainers: see
[docs/releasing.md](docs/releasing.md) for versioning and publishing.

## How this compares to an MCP gateway

Pontix is an MCP **server**, not a gateway. It does not proxy other people's
servers — it owns its connectors end to end, which is what lets it report that a
service changed shape, recover an auth session, and owe politeness to an API
that never agreed to be called.

A gateway does things Pontix does not, and the two work together.
[docs/positioning.md](docs/positioning.md) says exactly which, in both
directions.

## Migrating from the `conduit` name

The project was renamed from conduit to **Pontix**. Nothing was published under
the old name, but a setup that already runs keeps the old names in four places
you control. Nothing falls back to the old names, so each step below is yours
to do. Skipping one does not always fail the same way:

- **Fails loudly:** step 1 (a `CONDUIT_*` variable is ignored, so the module
  reports a missing credential naming the `PONTIX_*` variable), step 4 (the
  client cannot find `conduit`).
- **Fails quietly:** step 2's panel config (without `~/.config/pontix/panel.json`
  `pontix serve` finds no recorded choice and **starts every installed
  module**, including ones you had switched off), step 3 (the panel comes up
  with an empty volume and just looks wiped), a leftover `CONDUIT_HTTP_TOKEN`
  or `CONDUIT_HTTP_ALLOWED_HOSTS` (see step 1), and a leftover
  `CONDUIT_PANEL_PASSPHRASE` (ignored, so the panel asks you to create an account
  with a setup code instead of your old passphrase).

Do them in this order, with the panel and any `conduit serve` stopped, and
finish step 2 before you start anything.

### 1. Environment variables

Every `CONDUIT_*` variable is now `PONTIX_*`, with the same meaning:
`CONDUIT_SECRET_KEY` becomes `PONTIX_SECRET_KEY`, `CONDUIT_GCAL_REFRESH_TOKEN`
becomes `PONTIX_GCAL_REFRESH_TOKEN`, `CONDUIT_PANEL_PASSPHRASE` becomes
`PONTIX_PANEL_PASSPHRASE`, and so on for all of them. Rename them in your env
file, shell profile, launcher scripts and compose environment. For an env file:

```bash
sd 'CONDUIT_' 'PONTIX_' /absolute/path/conduit.env
```

A variable still spelled `CONDUIT_*` is ignored, which looks like a missing
credential. Run `pontix inspect` to see what each module still needs.

**Two of them fail quietly, and `inspect` will not show it.** If you serve over
HTTP, `CONDUIT_HTTP_TOKEN` and `CONDUIT_HTTP_ALLOWED_HOSTS` are ignored like
the rest, but nothing reports a credential missing. Bound off loopback, the hub
refuses to start without `PONTIX_HTTP_TOKEN`, so that case is loud. Bound to
loopback, which is the default, the hub starts with **no token**: a setup behind
a reverse proxy or a tunnel silently loses its authentication, and without
`PONTIX_HTTP_ALLOWED_HOSTS` the host allowlist falls back to the bound address.
Rename both before the first `pontix serve --http`.

### 2. The credential store on disk

The defaults moved from `~/.config/conduit/` to `~/.config/pontix/`, and the
files `conduit.env` and `conduit.key` became `pontix.env` and `pontix.key`.
The store holds your encrypted secrets, so move it, do not recreate it. These
commands never overwrite anything and never delete anything.

**Do not skip this step.** It also carries `panel.json`, the file that records
which modules you enabled. If it is missing, `pontix serve` does not fail: it
starts every installed module. Nothing warns you.

`~/.config/pontix/` may already exist (running `pontix inspect` after the
rename creates it), and then a plain `mv ~/.config/conduit ~/.config/pontix`,
with or without `-n`, would move the old directory *inside* it and leave the
store at `~/.config/pontix/conduit/secrets.json`. So move the entries, not the
directory:

```bash
mkdir -p ~/.config/pontix
find ~/.config/conduit/. ! -name . -prune -exec mv -n {} ~/.config/pontix/ \;
[ -f ~/.config/conduit.key ] && mv -n ~/.config/conduit.key ~/.config/pontix.key
[ -f ~/.config/pontix/conduit.env ] && mv -n ~/.config/pontix/conduit.env ~/.config/pontix/pontix.env
rmdir ~/.config/conduit
```

`find` lists every direct entry of the old directory, dotfiles included,
without descending into them and without shell globs (so an empty directory or
zsh's "no matches found" cannot break it). `mv -n` skips any entry whose name
already exists in the target instead of overwriting it. Whatever was skipped
stays in `~/.config/conduit`, and the final `rmdir` then refuses to remove it,
so you can compare the two copies yourself. **No command in that block deletes
anything.**

**Expect `rmdir` to refuse, and expect `status.json` to be why.** It is a cache
of the last `serve` run, rewritten by the next one, and running `pontix inspect`
after the rename already wrote a fresh copy into the new directory. So the two
collide, the old one is skipped, and the directory is left holding it. That is
the migration working, not failing. Removing the leftover is a separate step
further down, taken after you have read what the check reports — not a line
buried in a block you pasted. First, check:

```bash
[ -f ~/.config/pontix/secrets.json ] && echo "store: ok" || echo "store: MISSING"
[ ! -e ~/.config/pontix/conduit ] && echo "nesting: none" || echo "nesting: PRESENT, see below"
if [ ! -e ~/.config/conduit ]; then echo "old dir: gone"; else echo "old dir: still here, holding:"; ls -A ~/.config/conduit; fi
```

Anything listed under `old dir: still here` is a name that exists in both
places, so it was not moved. Compare the two copies and decide; do not start
anything while it is there.

If that list is **only** `status.json`, everything that matters moved and the
leftover is the regenerated cache described above. Remove it and the now-empty
directory yourself:

```bash
rm ~/.config/conduit/status.json && rmdir ~/.config/conduit
```

If anything else is listed, stop and look at it before deleting a thing. The
command above names one file on purpose: there is no `rm -r` anywhere in this
migration, and a step that could remove your secrets is not a step that should
be easy to paste past.

If `nesting: PRESENT` appears, an earlier attempt moved the directory inside the
new one. Fix it the same way, from the nested directory, then `rmdir` it:

```bash
find ~/.config/pontix/conduit/. ! -name . -prune -exec mv -n {} ~/.config/pontix/ \;
rmdir ~/.config/pontix/conduit
```

If your key or env file lives elsewhere, rename it there and point
`PONTIX_SECRET_KEY_FILE` / `--env-file` at it. The key's contents do not change,
so nothing is re-encrypted. Do not start anything until the three checks above
read `store: ok`, `nesting: none` and `old dir: gone`.

The control panel also renamed what your browser holds: the session cookie
`conduit_panel` is now `pontix_panel`, so you are logged out once, and the saved
language preference `conduit.locale` (now `pontix.locale`) resets to the default.
The panel's request header `x-conduit-token` is now `x-pontix-token`; the panel's
own page sends it, so only a script calling the panel API needs updating.

### 3. The Docker volume

Compose names a volume after its project. The panel's project was `conduit` and
is now `pontix`, so the existing data (enabled modules and the panel's
credential file) sits in the volume `conduit_conduit-data` while the new
deployment mounts an empty `pontix_pontix-data`. Nothing is deleted; the panel
just looks wiped. Copy the data across before the first `docker compose up`:

```bash
docker compose -p conduit down
docker volume inspect conduit_conduit-data
docker volume create pontix_pontix-data
docker run --rm \
  -v conduit_conduit-data:/from:ro -v pontix_pontix-data:/to alpine \
  sh -c 'mkdir -p /to/state && cp -a /from/. /to/state/ \
    && { [ ! -e /to/state/conduit.env ] || mv /to/state/conduit.env /to/state/pontix.env; } \
    && chown -R 1000:1000 /to'
docker run --rm -v pontix_pontix-data:/d alpine ls -la /d/state
```

The image keeps its data in three directories of the one volume (`secrets/`,
`key/` and `state/`), so the old files go under `state/`, and `chown` hands them
to the unprivileged `node` user (uid 1000) the container runs as. The one image
now also runs the MCP server and generates the secret key on first start.

Then start the panel with `PONTIX_PANEL_PASSPHRASE` set to your old passphrase
(without one the panel asks you to create an account instead). A leftover
`CONDUIT_PANEL_SECURE_COOKIES` is ignored too: set `PONTIX_PANEL_SECURE_COOKIES`
to `true` behind a TLS proxy, or leave it unset and the cookie follows the
address you sign in from. Once you have confirmed
it shows your modules, `docker volume rm conduit_conduit-data` reclaims the old
copy. Connector
icons now live in the `pontix-icons` volume and are downloaded again by
themselves. If you had put artwork of your own in the folder step 2 moved, set
`PONTIX_ICON_DIR=~/.config/pontix/icons` to keep using it.

### 4. The MCP client configuration

The binary is `pontix`, not `conduit`, and the status tool is `pontix_status`,
not `conduit_status`. A client that spawns `conduit serve` fails with command
not found until its config is edited. In each client's MCP config, change the
command and any env-file path:

```json
{
  "mcpServers": {
    "pontix": {
      "command": "pontix",
      "args": ["serve", "--env-file", "/absolute/path/pontix.env"]
    }
  }
}
```

On macOS the Claude Code command makes the system ask for "password data for new
item": paste the Pontix **token** there (not a password of your own), twice, and
expect nothing to show while you paste. Type `/mcp` in Claude Code to check that
`pontix` is connected.

Restart the client, then ask it for `pontix_status` to confirm every module you
expect came up.

## License

**AGPL-3.0-only, and free software.** Self-hosting is free forever; running
Pontix as a service for other people means offering them the source of your
version. No feature is withheld and nothing is sold.

Contributions are accepted under the [Developer Certificate of
Origin](https://developercertificate.org/): sign off each commit with
`git commit -s`. [LICENSING.md](LICENSING.md) explains the licence, the sign-off,
and why the licence is not MIT.

Pontix is not affiliated with any of the services it connects to. See
[docs/legal.md](docs/legal.md) for the scope this project is built for — your
own data, your own account, your own machine — and the limits that come with it.
