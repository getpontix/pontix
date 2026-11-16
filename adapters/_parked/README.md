# Parked connectors

This folder holds connectors that are parked. The code is kept, but a parked
connector is not part of the workspace, is not installed by the CLI, and is not
listed as available in the catalog, the landing page or the docs.

## Playtomic

Parked on 2026-11-16. The Playtomic API (`api.app.playtomic.io`) now enforces
Firebase App Check (iOS App Attest) on login and on every authenticated
endpoint. That token is minted by Apple hardware bound to the genuine app and
the device, expires after about an hour, and cannot be generated outside the
app, so Pontix cannot authenticate.

To revive it:

1. Move the folder back under `adapters/` (so the `adapters/*` workspace glob
   picks it up again).
2. Move `e2e-playtomic.test.ts` back to `packages/cli/src/`, where its imports
   of CLI internals resolve. It was relocated here with the adapter.
3. Re-add `@pontix/adapter-playtomic` as a devDependency of `packages/cli`.
4. Restore the user-facing mentions removed when it was parked: the landing
   card and hero service (EN + ES), the `docs/connectors.md` entry, the root
   README and `.env.example` credentials, and the CLI README install line.
5. Revisit `packages/cli/src/e2e-hub.test.ts`, which was rewritten without
   playtomic.
