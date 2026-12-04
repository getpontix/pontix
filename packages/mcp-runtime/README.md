# @pontix/mcp-runtime

Serves [Pontix](https://github.com/getpontix/pontix) adapters as MCP tools.
Hand it any number of adapters and it builds one MCP server from them: tools
namespaced by module (`gcal_list_events`), writes left unregistered unless the
operator allows them, one session, rate limiter and cache per module, and a
status report of which modules came up and which did not.

It speaks stdio, and streamable HTTP and server-sent events for clients that are
not a local child process. Anything off loopback needs a bearer token.

Most people never import this: the `pontix` command from
[`@pontix/cli`](https://www.npmjs.com/package/@pontix/cli) already uses it. Install it
when you are embedding Pontix in your own process.

## Install

```bash
npm install @pontix/mcp-runtime @pontix/core @pontix/adapter-gcal
```

The connector is only the one the example below serves; use any
`@pontix/adapter-<service>`. Every connector default-exports its adapter.

Node 20.12 or newer.

## Use

```ts
import { serveAdapters } from "@pontix/mcp-runtime";
import gcal from "@pontix/adapter-gcal";

await serveAdapters([gcal], { allowWrites: false });
```

`serveAdapters` connects the server to stdio. `buildServer` returns the server
without connecting it, and `serveHttp` serves the same adapters over HTTP.
`qualifiedToolName` gives the namespaced name a tool is exposed under.

## Accounts

One connector can serve several accounts. Every tool gains an optional
`account` argument (omitted means the primary account); an unknown name is an
error that lists the known ones. Accounts are found in the credential store
(`module@account`) and the environment (`FIELD__ACCOUNT`), and the primary
account's name comes from `accountsPath` (`accounts.json`, `principal` when
omitted). `default`, the name it had before, still reaches the primary account
unless an account really called `default` exists. `allowWrites` entries may end in `:account` (`wallapop:work`) to
open writes for that account only. Accounts added or removed in the store
while the server runs are started or stopped without a restart. Activity events
carry `account` for every account but the primary one.

A reload of an account that failed is kept as that account's `problem` in
`ModuleStatus.accounts`, and the working session stays. It is retried (growing
gaps, a bounded number of tries) only when the failure can pass by itself:
network, timeout, 5xx, rate limit. A refusal such as a wrong password waits for
the account's stored values to change. A stored or environment account that
carries the primary's name is not served and appears in `ModuleStatus.conflicts`.

## More

- [Architecture](https://github.com/getpontix/pontix/blob/main/docs/architecture.md)
- [Project README](https://github.com/getpontix/pontix#readme)

## Licence

AGPL-3.0-only. Free software: you can use, study, change and share it under the
terms of the GNU Affero General Public License, version 3.
