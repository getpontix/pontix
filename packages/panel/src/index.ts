#!/usr/bin/env node
import { SecretStore, defaultAccountsPath, defaultSecretsPath, defaultKeyFilePath, resolveSecretKey } from "@pontix/core";
import { homedir } from "node:os";
import { join } from "node:path";
import { isLoopback, resolveAuthMode, resolveSecureCookies } from "./mode.js";
import { createPanel } from "./server.js";

/**
 * Local control panel for pontix.
 *
 * It decides which modules run and reports what each still needs. It holds no
 * credential: the values live in the environment file `pontix serve` reads,
 * and the panel only ever reports whether a variable is set.
 */
async function main(): Promise<void> {
  const host = process.env["PONTIX_PANEL_HOST"] ?? "127.0.0.1";
  // Opened before the front door is decided, because holding the key is what
  // makes a passphrase mandatory.
  const secretsPath =
    process.env["PONTIX_SECRETS_FILE"] ?? defaultSecretsPath(homedir());
  // The same resolution `pontix serve` uses, so one key file serves both and
  // there is no version of this where the panel writes what the server cannot
  // read.
  const secretKey = resolveSecretKey({
    key: process.env["PONTIX_SECRET_KEY"],
    keyFile: process.env["PONTIX_SECRET_KEY_FILE"],
    secretsPath,
    defaultKeyFile: defaultKeyFilePath(homedir()),
  });
  const secrets = secretKey === undefined ? undefined : SecretStore.open(secretsPath, secretKey);

  const { openAccess, passphrase } = resolveAuthMode({
    host,
    noAuth: process.env["PONTIX_PANEL_NO_AUTH"] === "true",
    passphrase: process.env["PONTIX_PANEL_PASSPHRASE"],
    canWriteCredentials: secrets !== undefined,
  });

  // Decided up front, with the other refusals, so a missing switch stops the
  // panel before it opens a socket.
  const secureCookies = resolveSecureCookies(process.env["PONTIX_PANEL_SECURE_COOKIES"]);
  const port = readPort(process.env["PONTIX_PANEL_PORT"]);
  const configPath =
    process.env["PONTIX_PANEL_CONFIG"] ?? join(homedir(), ".config", "pontix", "panel.json");
  const { listen } = createPanel({
    ...(passphrase === undefined ? {} : { passphrase }),
    openAccess,
    // Beside the config, so a restart keeps you signed in. Delete it to sign
    // every session out.
    sessionKeyPath: `${configPath}.key`,
    ...(secrets === undefined ? {} : { secrets }),
    // AGPL-3.0 section 13. Set this to your own repository if you serve a
    // modified panel to anyone but yourself.
    ...(process.env["PONTIX_PANEL_SOURCE_URL"] === undefined
      ? {}
      : { sourceUrl: process.env["PONTIX_PANEL_SOURCE_URL"] }),
    configPath,
    sources: {
      cli: process.env["PONTIX_CLI"] ?? "pontix",
      envFile: process.env["PONTIX_ENV_FILE"] ?? join(homedir(), ".config", "pontix", "pontix.env"),
      statusFile:
        process.env["PONTIX_STATUS_FILE"] ?? join(homedir(), ".config", "pontix", "status.json"),
      iconDir:
        process.env["PONTIX_PANEL_ICONS"] ?? join(homedir(), ".config", "pontix", "icons"),
      // The same file `pontix serve` reads for each primary account's name.
      accountsFile: process.env["PONTIX_ACCOUNTS_FILE"] ?? defaultAccountsPath(homedir()),
      // What each connector's own account said about its field names.
      confirmationsFile:
        process.env["PONTIX_CONFIRMATIONS_FILE"] ?? join(homedir(), ".config", "pontix", "confirmations.json"),
    },
    // `off` skips every registry request. Anything else leaves the check on.
    ...(process.env["PONTIX_PANEL_UPDATE_CHECK"]?.trim().toLowerCase() === "off"
      ? { updates: null }
      : {}),
    host,
    port,
    // Behind a proxy that terminates TLS, the session cookie should refuse to
    // travel in clear. Bound to loopback there is no TLS to demand. Always
    // stated by the operator; see resolveSecureCookies.
    secureCookies,
  });

  const address = await listen();
  process.stdout.write(`pontix panel listening on http://${address.host}:${address.port}\n`);
  process.stdout.write(
    secrets === undefined
      ? "Credentials come from the environment file. Set PONTIX_SECRET_KEY to manage them here instead.\n"
      : `Credentials are managed here, encrypted in ${secretsPath}.\n`,
  );
  process.stdout.write(
    openAccess
      ? "No front door: PONTIX_PANEL_NO_AUTH is set, and this panel is open to anything that can reach loopback.\n"
      : "Sessions survive a restart. Delete the .key file beside the config to sign everyone out.\n",
  );
  if (!isLoopback(host)) {
    process.stdout.write(
      "This panel is bound to a non-loopback address. Put it behind TLS and set PONTIX_PANEL_SECURE_COOKIES=true.\n",
    );
  }
}

function readPort(raw: string | undefined): number {
  if (raw === undefined || raw === "") return 7801;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`PONTIX_PANEL_PORT must be a port number, got "${raw}"`);
  }
  return value;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`, () => process.exit(1));
});
