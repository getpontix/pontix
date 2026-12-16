#!/usr/bin/env node
import { SecretStore, defaultAccountsPath, defaultApiTokensPath, defaultSecretsPath, defaultKeyFilePath, DEFAULT_PANEL_PORT, readFilesServing, resolveSecretKey } from "@pontix/core";
import { homedir } from "node:os";
import { join } from "node:path";
import { isLoopback, resolveAuthMode, resolveSecureCookies } from "./mode.js";
import { credentialedViewUrl, warnInsecureViewUrl } from "./login-view-url.js";
import { readPublicUrl } from "./oauth.js";
import { createPanel, inContainer } from "./server.js";
import { panelTokenStore } from "./api-tokens-api.js";
import { OwnerAccountStore, ownerAccountPath } from "./owner-account.js";
import { resetPassword, terminalIo } from "./reset-password.js";
import { setupBlock } from "./setup.js";
import { mcpServersRoot } from "./mcp-server-test.js";
import { startModuleLayer } from "./layer-start.js";
import { type Sources } from "./modules.js";
import { StartupInstaller, installedFromCli } from "./startup-install.js";
import { UpdateChecker } from "./updates.js";
import { compatibleLatest } from "./compatible-version.js";
import { imageCoreVersion, moduleLayerDir } from "./module-layer.js";
import { recordInitialChoice } from "./initial-choice.js";
import { existsSync } from "node:fs";

/**
 * Local control panel for pontix.
 *
 * It decides which modules run and reports what each still needs. It holds no
 * credential: the values live in the environment file `pontix serve` reads,
 * and the panel only ever reports whether a variable is set.
 */
/**
 * The address the page links to while a browser sign-in runs. It becomes an
 * `href`, so only an http(s) address is accepted: a typo stops the panel at
 * start rather than putting a `javascript:` link on the page.
 */
function readViewUrl(raw: string | undefined, name = "PONTIX_LOGIN_VIEW_URL"): string | undefined {
  const value = raw?.trim() ?? "";
  if (value === "") return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not a URL. Expected something like http://localhost:3000.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${name} must start with http:// or https://.`);
  }
  return url.toString();
}

function readConfigPath(): string {
  return process.env["PONTIX_PANEL_CONFIG"] ?? join(homedir(), ".config", "pontix", "panel.json");
}

async function main(): Promise<void> {
  const [command] = process.argv.slice(2);
  if (command === "reset-password") {
    const io = terminalIo();
    try {
      process.exitCode = await resetPassword(new OwnerAccountStore(ownerAccountPath(readConfigPath())), io, {
        passphrase: process.env["PONTIX_PANEL_PASSPHRASE"],
        uid: process.getuid?.(),
      });
    } finally {
      io.close();
    }
    return;
  }
  // A mistyped command must not start a second panel.
  if (command !== undefined) throw new Error(`Unknown command "${command}". Run pontix-panel with nothing, or pontix-panel reset-password.`);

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

  // A bad port stops the panel here, before it opens a socket.
  const port = readPort(process.env["PONTIX_PANEL_PORT"]);
  // Read once: the browser a connector's human check is passed in.
  const cdpUrl = (process.env["PONTIX_LOGIN_CDP_URL"] ?? "").trim();
  const loginViewUrl = readViewUrl(process.env["PONTIX_LOGIN_VIEW_URL"]);
  // Plain HTTP to another machine cannot work: the viewer refuses it. Said once, at start.
  warnInsecureViewUrl(loginViewUrl);
  // The same address with the viewer's login in it, for opening the window
  // only. Kept apart from the plain one, which is what the page draws.
  const loginViewOpenUrl = credentialedViewUrl(
    loginViewUrl,
    process.env["PONTIX_LOGIN_VIEW_PASSWORD_FILE"],
    process.env["PONTIX_LOGIN_VIEW_USER"],
  );
  // Where clients reach the MCP server, and the file holding its token. Both
  // come from the image's entrypoint; run the panel alone and neither is set.
  const mcpUrl = readViewUrl(process.env["PONTIX_MCP_PUBLIC_URL"], "PONTIX_MCP_PUBLIC_URL");
  // Where the operator's browser reaches this panel; the OAuth redirect goes there.
  const publicUrl = readPublicUrl(process.env["PONTIX_PANEL_PUBLIC_URL"]);
  // Unset is not a refusal: the public URL decides, and with neither set each
  // sign-in decides from its own Origin (see resolveSecureCookies). A set but
  // unrecognised value still stops the panel here.
  const { secure: secureCookies } = resolveSecureCookies(process.env["PONTIX_PANEL_SECURE_COOKIES"], publicUrl);
  const mcpTokenFile = process.env["PONTIX_HTTP_TOKEN_FILE"]?.trim() || undefined;
  const configPath = readConfigPath();
  const sources: Sources = {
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
  };
  const container = inContainer();
  const moduleLayer = await startModuleLayer({ container });
  const updateCheckOff = process.env["PONTIX_PANEL_UPDATE_CHECK"]?.trim().toLowerCase() === "off";
  // Connectors the config enables but nothing holds are installed after the
  // panel is up, never in front of it; see startup-install.ts. Only a container
  // has a layer to install into.
  // The first start with no panel.json records a choice (what the layer holds
  // now), so everything installed afterwards starts switched off.
  if (container && moduleLayer !== undefined) {
    const layerDir = moduleLayerDir();
    if (layerDir !== undefined) {
      try {
        const recorded = recordInitialChoice(configPath, layerDir);
        if (recorded !== null) process.stderr.write(`pontix-panel: recorded the initial choice: ${recorded.length} connector(s) enabled.\n`);
      } catch (error) {
        process.stderr.write(`pontix-panel: could not record the initial choice: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
  }
  const compatible = updateCheckOff
    ? undefined
    : compatibleLatest(new UpdateChecker(), imageCoreVersion(), { warn: (line) => process.stderr.write(`${line}\n`) });
  const startupInstaller = container
    ? new StartupInstaller({
        configPath,
        installedIds: installedFromCli(configPath, sources, secrets),
        ...(moduleLayer === undefined ? {} : { layer: moduleLayer }),
        ...(compatible === undefined ? {} : { latest: compatible }),
      })
    : undefined;
  // Beside the config, like the other state files. Used only when no passphrase is set.
  const ownerAccount = new OwnerAccountStore(ownerAccountPath(configPath));
  const { listen, setupCode } = createPanel({
    // One logger, shared: the MCP servers API uses it, and so does the account
    // door, which reports there that its file is unusable or that setup closed
    // (path and reason, never contents). Without it those go nowhere.
    mcpLogger: { warn: (message, meta) => process.stderr.write(`${message}${meta === undefined ? "" : ` ${JSON.stringify(meta)}`}\n`) },
    ownerAccount,
    container,
    ...(startupInstaller === undefined ? {} : { startupInstalls: startupInstaller }),
    ...(compatible === undefined ? {} : { compatibleVersion: compatible }),
    ...(moduleLayer === undefined ? {} : { moduleLayer }),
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
    // The file `pontix serve` and `pontix tokens` read, resolved the same way.
    apiTokens: panelTokenStore(defaultApiTokensPath(process.env, homedir())),
    // The directory `pontix serve` installs external MCP servers under, so a test installs into the same place.
    mcpServersDir: mcpServersRoot(process.env),
    // The same directory the server writes into; the container entrypoint sets it for both.
    // Only the directory and retention: a malformed size limit is the server's to refuse, not a reason for the panel not to start.
    files: readFilesServing(process.env, homedir()),
    sources,
    // `off` skips every registry request. Anything else leaves the check on.
    ...(updateCheckOff ? { updates: null } : {}),
    ...(loginViewUrl === undefined ? {} : { loginViewUrl }),
    // The browser a connector's human check is passed in; the panel never starts one for it.
    ...(cdpUrl === "" ? {} : { cdpUrl }),
    ...(loginViewOpenUrl === undefined ? {} : { loginViewOpenUrl }),
    ...(mcpUrl === undefined && mcpTokenFile === undefined
      ? {}
      : { mcp: { ...(mcpUrl === undefined ? {} : { url: mcpUrl }), ...(mcpTokenFile === undefined ? {} : { tokenFile: mcpTokenFile }) } }),
    ...(publicUrl === undefined ? {} : { publicUrl }),
    host,
    port,
    // Behind a proxy that terminates TLS, the session cookie should refuse to
    // travel in clear. Bound to loopback there is no TLS to demand. Always
    // stated by the operator; see resolveSecureCookies.
    secureCookies,
  });

  const address = await listen();
  startupInstaller?.start();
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
  // Empty unless setup is open. The only place the code is ever written out.
  const block = setupBlock(setupCode(), publicUrl, address);
  if (block !== "") process.stdout.write(`${block}\n`);
  // A container has to bind every interface to be reachable at all, so there
  // the warning is about how the port is published, which it cannot see.
  if (!isLoopback(host)) {
    process.stdout.write(
      container
        ? "If you publish this port beyond this machine, put it behind TLS. The default compose.yaml does not.\n"
        : "This panel is bound to a non-loopback address. Put it behind TLS.\n",
    );
  }
}

function readPort(raw: string | undefined): number {
  if (raw === undefined || raw === "") return DEFAULT_PANEL_PORT;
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
