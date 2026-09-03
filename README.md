# conduit-mcp

A community catalog of MCP connectors for services that never shipped an
official API — marketplaces, supermarkets, local tools. You bring your own
credentials, the connectors run on your machine, and your assistant gets a
`mercadona_list_orders` tool instead of a browser tab.

> Status: **early.** The contract, the runtime and the authentication
> lifecycle are in place and tested. The pilot connector (Mercadona) is
> implemented but has not yet been run against a live account.

## Why this exists

MCP made it trivial to expose a tool to an assistant. It did nothing about the
hard part: the services you actually use every day have no API. Writing the MCP
plumbing takes an afternoon; keeping a connector alive against an undocumented
endpoint is the real, ongoing work — and it is work worth sharing.

## Architecture

```
packages/core          Adapter contract, auth lifecycle, HTTP client, rate limiting, cache
packages/mcp-runtime   Serves any number of modules from one process
packages/cli           `conduit serve` / `conduit inspect`
adapters/_template     Starting point for a new connector
adapters/mercadona     Pilot connector (read-only; mappers unverified)
adapters/playtomic     Second connector; the one with token renewal
adapters/wallapop      Stub — no captured requests yet
```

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

## Rules of the project

1. **Read-only by default.** Write-capable tools stay unregistered unless the
   operator passes `--allow-writes`.
2. **Your credentials, your machine.** Nothing is committed, proxied, or
   shared between adapters.
3. **Polite by construction.** Every request goes through a rate limiter, one
   per module, so one busy connector cannot spend another's budget.
4. **Honest labelling.** Each adapter declares its `sourceKind`, so users know
   whether they are on a documented API or an undocumented one.
5. **Personal use.** Not a scraping platform, not a data resale pipeline. See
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
