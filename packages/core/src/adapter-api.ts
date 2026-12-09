/**
 * What a connector is handed, and the one thing it is not.
 *
 * `@pontix/core` is the host's surface: it holds the credential store, the
 * key resolution that opens it and the environment resolution that fills it.
 * An adapter is arbitrary code running in the operator's process beside every
 * other connector's credentials, and pontix is meant to accept connectors
 * written by people the operator has never met. Handing one `SecretStore`
 * means handing it every other connector's secrets, on disk, with no
 * environment to scrub.
 *
 * So this is the entry an adapter imports — `@pontix/core/adapter` — and it
 * carries everything a connector actually uses and nothing that opens a store.
 *
 * **Narrow on purpose, and no narrower.** Measured across all five adapters on
 * 2026-11-13: not one of them imports a host symbol, so nothing here changes
 * what a connector can do today. Removing more would break working connectors
 * to buy nothing — a `RateLimiter` an adapter builds for itself does not
 * remove the one the host gates `session.http` with.
 *
 * **What this is not.** A subpath declares a boundary; it does not enforce one.
 * An adapter that wants the store can still `await import("@pontix/core")`,
 * because Node resolves that through `node_modules` whatever the adapter's own
 * manifest says, and no static check sees a dynamic specifier. What this buys
 * is that reaching across stops being ambient and becomes a deliberate act
 * that `packages/cli/src/adapter-contract.ts` catches in the ordinary case.
 * Preventing it outright needs one process per adapter.
 */

export * from "./adapter.js";
export * from "./auth.js";
export * from "./cache.js";
export * from "./errors.js";
export * from "./http.js";
export * from "./instant.js";
export * from "./files.js";
export * from "./logger.js";
export * from "./mapper.js";
export * from "./rate-limit.js";
export * from "./zod.js";

// From `credentials.js`, the declaration half only. An adapter's manifest is
// built out of these types; `resolveCredentials` and `CredentialSource` are
// how the host fills one, and they stay on the host's side of the line.
export type { CredentialField, CredentialSpec, ResolvedCredentials } from "./credentials.js";
export { redact } from "./credentials.js";
