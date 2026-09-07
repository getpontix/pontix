# Contributing

## Adding a connector

Start at [docs/adapter-guide.md](docs/adapter-guide.md). It is the whole
process, checklist included.

## Ground rules

1. Read-only first. A write-capable tool needs a clear justification in the PR.
2. Never commit credentials, tokens, cookies, or session dumps. Fixtures must
   be scrubbed.
3. Adapters may not depend on each other. Shared behaviour belongs in
   `@conduit/core`.
4. Adapters may not import the MCP SDK.
5. Keep the default rate limit low. Politeness towards upstreams is a feature.

## Development

Node comes from `.tool-versions` (22.22.1). `pnpm@9.12` refuses to run on
anything below Node 22.13, so use a version manager rather than your system Node.
`.tool-versions` is read by asdf and mise; on Windows, pin the same version with
nvm-windows or volta.

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

## Before your first pull request

Sign the [Contributor Licence Agreement](CLA.md). It is one comment on your PR.

The reason is not paperwork: conduit is offered under AGPL-3.0 **and** under a
commercial licence, and offering the second one requires the right to license
every line under terms other than AGPL. Only the author of a line can grant
that, so an unsigned contribution cannot be merged.

You keep the copyright in what you write, and you may use your own work anywhere
else under any terms. [LICENSING.md](LICENSING.md) explains the arrangement, and
[CLA.md](CLA.md) says exactly what is granted and what is not.

Issues, bug reports and suggestions need no agreement, and are just as useful.

**Know what you are contributing to.** Every line here is AGPL-3.0 and stays
free, connectors included — they are never sold. What is paid for is a
commercial licence (the same code, different terms) and a drift feed, which is
not a withheld feature but a dataset that only exists because installations
report into it. LICENSING.md sets that out in full, and it is worth two minutes
before you sign anything.

## Pull requests

- One connector or one concern per PR.
- Mapper changes need fixture updates in the same PR.
- If you change the adapter contract in `@conduit/core`, update
  `docs/architecture.md` and every affected adapter in the same PR.

## Removing a connector

If a service objects to a connector, it is removed without argument. That is
the deal that keeps this project viable.
