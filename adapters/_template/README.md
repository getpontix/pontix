# Adapter template

Starting point for a new connector.

1. Copy this folder to `adapters/<service>`.
2. Rename the package to `@conduit/adapter-<service>`.
3. Replace every `EXAMPLE` marker.
4. Set `sourceKind` honestly — it tells users how fragile the connector is.
5. Declare every credential in `credentials.fields`; read them only from `context.credentials`.
6. Keep every tool `readOnly: true` until the connector has been in use for a while.

See `../../docs/adapter-guide.md` for the full checklist.
