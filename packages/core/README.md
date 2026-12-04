# @pontix/core

The contract every [Pontix](https://github.com/getpontix/pontix) connector is
written against, and the helpers it runs on: the adapter manifest, the
authentication lifecycle, an HTTP client, rate limiting, a cache, mappers that
read fields from data, and `zod`.

If you only want to use Pontix, you do not need this package: install
[`@pontix/cli`](https://www.npmjs.com/package/@pontix/cli) and a connector. Install
core when you are writing a connector, or building something that hosts one.

## Install

```bash
npm install @pontix/core
```

Node 20.12 or newer.

## Writing a connector

A connector imports the **adapter entry**, `@pontix/core/adapter`, and nothing
else from this package:

```ts
import { defineTool, z } from "@pontix/core/adapter";
```

`zod` comes from there too, on purpose: two copies of zod produce two sets of
classes, and a schema built by one fails every `instanceof` the other makes.

The package root, `@pontix/core`, is the host's surface. It carries the
credential store and the key resolution that opens it, so a connector must not
import it. The CLI's contract test fails when one does.

A connector declares what it can do (tools, inputs, credentials, source kind)
and never imports the MCP SDK. The runtime turns that declaration into a server.

## Credentials and accounts (hosts)

`SecretStore` keeps credentials in one encrypted file. `resolveCredentials`
reads the store first and the environment second.

A connector can serve several accounts of one service. Account names are
lowercase letters and digits, starting with a letter, up to 24 (`personal`,
`maria`). The **primary** account is stored and configured exactly as before
accounts existed: `secrets[module][field]` in the store and the declared
environment names. Its name is chosen by the user and kept in `accounts.json`
(`{ "duin": { "primary": "personal" } }`), `principal` until then (`default` when a named account already has that name,
and still accepted as another name for the primary); renaming it
changes no secret. Every other account lives under `module@account` in the
store, with the account bound into the encryption, and reads `FIELD__ACCOUNT`
from the environment (`PONTIX_WALLAPOP_REFRESH_TOKEN__WORK`). Existing store
files and environments need no migration.

`discoverAccounts` lists a module's accounts, primary first. Naming the primary
account (`setPrimaryAccount`) takes the module's other accounts and refuses a
name one of them already has. Names are checked on every read as well as every
write. None of this is on
`@pontix/core/adapter`: a connector never sees which account it is serving.

## More

- [Writing an adapter](https://github.com/getpontix/pontix/blob/main/docs/adapter-guide.md)
- [Architecture](https://github.com/getpontix/pontix/blob/main/docs/architecture.md)
- [Project README](https://github.com/getpontix/pontix#readme)

## Licence

AGPL-3.0-only. Free software: you can use, study, change and share it under the
terms of the GNU Affero General Public License, version 3.
