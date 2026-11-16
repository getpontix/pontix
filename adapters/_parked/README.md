# Parked connectors

This folder holds connectors that are parked. The code is kept, but a parked
connector is not part of the workspace, is not installed by the CLI, and is not
shown in the catalog, the landing page or the docs.

## Playtomic

Parked on 2026-11-16. The Playtomic API (`api.app.playtomic.io`) now enforces
Firebase App Check (iOS App Attest) on login and on every authenticated
endpoint. That token is minted by Apple hardware bound to the genuine app and
the device, expires after about an hour, and cannot be generated outside the
app, so Pontix cannot authenticate.

To revive it, move the folder back under `adapters/` and re-add
`@pontix/adapter-playtomic` as a devDependency of `packages/cli`.
