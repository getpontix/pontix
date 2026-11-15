# @pontix/core

The contract every [Pontix](https://github.com/angeltonio/pontix) connector is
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

## More

- [Writing an adapter](https://github.com/angeltonio/pontix/blob/main/docs/adapter-guide.md)
- [Architecture](https://github.com/angeltonio/pontix/blob/main/docs/architecture.md)
- [Project README](https://github.com/angeltonio/pontix#readme)

## Licence

AGPL-3.0-only. Free software: you can use, study, change and share it under the
terms of the GNU Affero General Public License, version 3.
