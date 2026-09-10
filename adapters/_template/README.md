# Adapter template

Starting point for a new connector.

1. Copy this folder to `adapters/<service>`.
2. Rename the package to `@conduit/adapter-<service>`.
3. Replace every `EXAMPLE` marker.
4. Set `sourceKind` honestly — it tells users how fragile the connector is.
5. Declare every credential in `credentials.fields`; read them only from `context.credentials`.
6. Keep every tool `readOnly: true` until the connector has been in use for a while.

## Where things go

```
mappers.json      where each field is read from — data, not code
src/mappers.ts    the connector's id, and the definitions loaded off disk
src/shapes.ts     what the tools promise — code, not data
src/session.ts    what a tool is handed, and how it is built
src/auth.ts       the AuthFlow, when the service issues a token from credentials
src/tools/        one file per tool: input schema, descriptions, transform, execute
src/index.ts      the manifest, and nothing else
```

**One file per tool**, because a tool is the unit somebody adds. Everything only
that tool needs lives with it; a transform two tools share moves to `shapes.ts`.

**Field names are data.** `mappers.json` is the part that breaks when a service
changes, so a rename is a JSON edit rather than a release. That includes the
**login response** — it is the payload with the least confirmed names in any
connector, because nobody captures a login twice, and reading it with a
hand-written `??` chain is the one place `conduit capture` cannot see and drift
cannot report. `adapters/playtomic/src/auth.ts` is the worked example.

Once the connector talks to a real account:

```bash
conduit capture <service> --env-file ~/.config/conduit/conduit.env
conduit capture <service> --env-file ~/.config/conduit/conduit.env --write
```

The first run reports which candidate each field actually read from — key names
only, never values. The second collapses each list to that name and lets you set
`verifiedAt`.

See `../../docs/adapter-guide.md` for the full checklist.
