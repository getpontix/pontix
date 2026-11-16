import { randomBytes, randomUUID } from "node:crypto";

/**
 * Wallapop's realm runs a custom Keycloak authenticator that refuses an
 * `/openid-connect/auth` request lacking `authContext`: a base64 JSON blob the
 * mobile app sends (appVersion, trackingUserID, sessionID, deviceOS,
 * justRegistered, deviceID, semanticVersion).
 *
 * Confirmed on 2026-11-16 that the check is for WELL-FORMEDNESS, not identity:
 * a login with a fully synthetic blob — random device and session ids, and even
 * a stale session reused from an earlier capture — was accepted. So this builds
 * a synthetic one rather than capturing the user's real device.
 *
 * `buildAuthContext` is called once, where the manifest is evaluated at module
 * load, and `pontix login wallapop` is a fresh process, so every login gets its
 * own device and session: no two installs share a fingerprint.
 *
 * The version fields are the app's own, not the user's, and they are the one
 * real breakage risk: if Wallapop ever enforces a newer minimum, the login
 * fails for everyone at once. They are read from the environment so the floor
 * can be raised without a rebuild.
 */

// deviceOS 2 is iOS, which the `ios` client this adapter uses already implies.
const DEVICE_OS = "2";

/** Four random lowercase letters, like the `mznx` the app prefixes a session with. */
function sessionPrefix(): string {
  let out = "";
  for (const byte of randomBytes(4)) out += String.fromCharCode(97 + (byte % 26));
  return out;
}

/** A session id in the app's shape: `<4 letters>-<UUID>-i-w`. */
function sessionId(): string {
  return `${sessionPrefix()}-${randomUUID().toUpperCase()}-i-w`;
}

/**
 * A signed integer like the app's tracking id. 62 random bits stay well inside
 * int64, and the leading sign mirrors the captured sample.
 */
function trackingUserId(): string {
  const value = randomBytes(8).readBigUInt64BE() & ((1n << 62n) - 1n);
  return `-${value.toString()}`;
}

/**
 * The blob the authorize request carries. Keys are written in the order the app
 * sends them; JSON is unordered, but matching it costs nothing and removes one
 * reason the validator might ever care.
 */
export function buildAuthContext(): string {
  const context = {
    appVersion: process.env["PONTIX_WALLAPOP_APP_VERSION"] ?? "989",
    trackingUserID: trackingUserId(),
    sessionID: sessionId(),
    deviceOS: DEVICE_OS,
    justRegistered: "false",
    deviceID: randomUUID().toUpperCase(),
    semanticVersion: process.env["PONTIX_WALLAPOP_SEMANTIC_VERSION"] ?? "1.338.0",
  };
  return Buffer.from(JSON.stringify(context), "utf8").toString("base64");
}
