# conduit-mcp

A community catalog of MCP connectors for your own accounts — mostly on
services that never shipped an official API: marketplaces, supermarkets, local
tools. You bring your own credentials, the connectors run on your machine, and
your assistant gets a `mercadona_list_orders` tool instead of a browser tab.

> Status: **early.** The contract, the runtime and the authentication
> lifecycle are in place and tested. Two connectors have been confirmed against
> a live account: Playtomic, whose field names were checked on 2026-09-08, and
> Google Calendar, checked on 2026-11-11 — the only connector that writes, and
> the one whose create and delete have each been run against a real calendar.
> The other two have not: Mercadona's names are guesses, and Wallapop has
> nothing implemented behind its tools.
>
> **Nothing is published to npm yet.** A connector runs from a checkout of this
> repository; the `pnpm add` below is how installing one is designed to work,
> not how it works today.

## Why this exists

MCP made it trivial to expose a tool to an assistant. It did nothing about the
hard part: most of the services you actually use every day have no API. Writing
the MCP plumbing takes an afternoon; keeping a connector alive against an
undocumented endpoint is the real, ongoing work — and it is work worth sharing.

That is still what the project is for, but the point is reaching *your own*
accounts from an assistant, and now and then the service does publish an API.
Google Calendar is one, and it is here for a reason other than convenience: the
value of several connectors in one process is composition. Your assistant can
read a padel match from Playtomic and put it in your calendar, reading from one
service and acting in another, with no sync engine in between. A calendar is
somewhere to write to. Every connector before it only read. It is also the first
`official_api` connector, so what its documented schema changes about the
machinery built for undocumented ones is still being found out.

## Architecture

```
packages/core          Adapter contract, auth lifecycle, HTTP client, rate limiting, cache
packages/mcp-runtime   Serves any number of modules from one process
packages/cli           `conduit serve` / `conduit inspect`
adapters/_template     Starting point for a new connector
adapters/gcal          Google Calendar, official API, the write tools — field names confirmed 2026-11-11
adapters/mercadona     Supermarket account and orders — field names UNCONFIRMED
adapters/playtomic     Padel matches — field names confirmed 2026-09-08
adapters/wallapop      Stub — no captured requests yet
```

**[docs/connectors.md](docs/connectors.md) is the inventory**: what each
connector returns, which tools need an opt-in, and — the column that decides
whether to trust one — whether a live account has ever confirmed its field
names. These services publish no schema, so an unconfirmed connector has
plausible names and no evidence.

The split is the whole design. An adapter declares **what** it can do — tools,
inputs, credentials, source kind — and never imports the MCP SDK. The runtime
turns that declaration into a server. When an upstream service changes, one
adapter breaks and everything else keeps working.

Read [docs/architecture.md](docs/architecture.md) before adding anything.

## Quick start

```bash
pnpm install
pnpm build

cp .env.example conduit.env   # fill in only the modules you use
conduit inspect               # what is installed, and what each one needs
conduit serve --env-file conduit.env
```

Then point your MCP client at conduit — **one entry, every module**:

```json
{
  "mcpServers": {
    "conduit": {
      "command": "conduit",
      "args": ["serve", "--env-file", "/absolute/path/conduit.env"]
    }
  }
}
```

`serve` with no module named loads the modules you enabled in the control panel,
or every module installed if you have never used it. So adding a service is
`pnpm add @conduit/adapter-<id>` and a switch — not another entry here. Tools
stay namespaced by module: `mercadona_list_orders`, `playtomic_get_player`.

No `env` block, so credentials never enter a synced file — and the file must be
named, because an implicit `.env` in whatever directory you run from could
redirect where a login carrying your credentials goes.

Startup is tolerant: a module you have not configured goes unavailable on its
own and the rest keep serving. Ask `conduit_status` which came up, which did
not, and what to fix.

Name modules to narrow it — `conduit serve mercadona` — when debugging one.

### Over HTTP, for clients that are not a local child process

```bash
conduit serve --http                    # loopback, no token needed
```

```
streamable HTTP  /mcp     current MCP clients, and what Alexa+ asks for
server-sent      /sse     what Home Assistant's MCP integration speaks
liveness         /health  no credential, so a tunnel can check it
```

Two transports because the clients worth reaching disagree, and dropping either
means not working with something. Modules start **once**: every connected client
gets its own server but they share the sessions, limiters and caches, so a
second client costs a map entry rather than another login.

**Anything that is not loopback needs a token.** Over stdio the parent process
is the boundary; over HTTP there is none, and whatever reaches the port can read
the accounts these connectors are logged into. `conduit serve --http --http-host
0.0.0.0` refuses to start and exits non-zero until `CONDUIT_HTTP_TOKEN` is set.

| | |
| --- | --- |
| `CONDUIT_HTTP_TOKEN` | Bearer token. Required off loopback, ≥24 characters. |
| `CONDUIT_HTTP_HOST` / `--http-host` | `127.0.0.1` |
| `CONDUIT_HTTP_PORT` / `--http-port` | `7800` |
| `CONDUIT_HTTP_ALLOWED_HOSTS` | Host names to answer to. **Set this behind a proxy or a tunnel**, where the Host a client sends is the external name and never matches the bound address. |

Host and origin are checked by default, resolved from what is actually
listening: without it, a page in a browser on the same network can be pointed
at this hub as if it were the page's own origin.

## Rules of the project

1. **Read-only by default.** Write-capable tools stay unregistered unless the
   operator passes `--allow-writes`. One tool is behind it today,
   `gcal_create_event`. The flag takes three forms: bare, which allows every
   write tool; a module id, `--allow-writes=gcal`; or one tool,
   `--allow-writes=gcal_create_event`. A grant naming a different module does
   not register it.
2. **Other people's data is declared, and off by default.** A tool that can
   return anything about anyone but you says so, names the kinds, and stays
   unregistered without `--allow-third-party-data`. What a tool returns goes to
   your model provider, and a third party's name cannot be taken back.
3. **Your credentials, your machine.** Nothing is committed, proxied, or
   shared between adapters. Either as environment variables, or typed into the
   control panel and encrypted with one key you hold — kept in a file both the
   panel and the server read, and never in the directory it protects. The store
   is read first, so both work and neither needs migrating.
4. **Polite by construction.** Every request goes through a rate limiter, one
   per module, so one busy connector cannot spend another's budget.
5. **Honest labelling.** Each adapter declares its `sourceKind`, so users know
   whether they are on a documented API or an undocumented one.
6. **Personal use.** Not a scraping platform, not a data resale pipeline. See
   [docs/legal.md](docs/legal.md).

## Contributing

New connectors are welcome — start from `adapters/_template` and follow
[docs/adapter-guide.md](docs/adapter-guide.md).

## How this compares to an MCP gateway

Conduit is an MCP **server**, not a gateway. It does not proxy other people's
servers — it owns its connectors end to end, which is what lets it report that a
service changed shape, recover an auth session, and owe politeness to an API
that never agreed to be called.

A gateway does things conduit does not, and the two work together.
[docs/positioning.md](docs/positioning.md) says exactly which, in both
directions.

## License

**AGPL-3.0-only.** Self-hosting is free forever; running conduit as a service
for other people means offering them the source of your version. A commercial
licence is available for organisations that cannot use AGPL, and that is how the
project is funded.

Contributions require a signed [CLA](CLA.md). [LICENSING.md](LICENSING.md)
explains both, and why the licence is not MIT.

Conduit is not affiliated with any of the services it connects to. See
[docs/legal.md](docs/legal.md) for the scope this project is built for — your
own data, your own account, your own machine — and the limits that come with it.
