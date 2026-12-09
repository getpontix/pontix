#!/usr/bin/env node
// Starts the MCP server and the panel in one container and keeps them together.
//
// Why one entrypoint and not two services: the panel switches modules on and
// off and stores credentials, and `pontix serve` hot-reloads both from the same
// files. They only work as a pair when they share one volume and one key, so
// this script is what makes `docker compose up` enough on a fresh volume.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const data = process.env.PONTIX_DATA_DIR ?? "/data";
const secretsDir = join(data, "secrets");
const keyDir = join(data, "key");
const stateDir = join(data, "state");
// Files a connector stores for the owner to download (see AdapterContext.files).
// An operator who points PONTIX_FILES_DIR elsewhere keeps their choice; both
// processes read the same path, so it is exported below either way.
const filesDir = process.env.PONTIX_FILES_DIR?.trim() || join(data, "files");

// Separate directories because the store refuses a key file that sits beside
// it: a key in the directory that is backed up with the secrets protects nothing.
for (const dir of [secretsDir, keyDir, stateDir, filesDir]) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // mkdir leaves an existing directory's mode alone, and a volume created by an
  // older run may be looser.
  chmodSync(dir, 0o700);
}

/** Reads a generated secret, or creates it. `wx` so two starts never overwrite a key that already protects data. */
function ensureSecret(path, generate, { newline = true } = {}) {
  try {
    const existing = readFileSync(path, "utf8").trim();
    if (existing !== "") return existing;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const value = generate();
  try {
    writeFileSync(path, newline ? `${value}\n` : value, { mode: 0o600, flag: "wx" });
  } catch (error) {
    // Another start created it between the read and the write: keep theirs,
    // never replace a key that may already protect data.
    if (error?.code !== "EEXIST") throw error;
    const existing = readFileSync(path, "utf8").trim();
    if (existing === "") throw new Error(`${path} exists but is empty; remove it only if nothing was stored with it`);
    return existing;
  }
  chmodSync(path, 0o600);
  return value;
}

const keyFile = process.env.PONTIX_SECRET_KEY_FILE ?? join(keyDir, "secret.key");
const tokenFile = join(keyDir, "http-token");

// Same format the READMEs tell people to create: `openssl rand -hex 32`. Skipped
// when the operator brings their own key through the environment.
if ((process.env.PONTIX_SECRET_KEY ?? "").trim() === "") {
  ensureSecret(keyFile, () => randomBytes(32).toString("hex"));
}

// Honour a token the operator set; otherwise keep one on the volume so clients
// do not have to be reconfigured at every restart.
const token = (process.env.PONTIX_HTTP_TOKEN ?? "").trim() || ensureSecret(tokenFile, () => randomBytes(32).toString("hex"));

const paths = {
  PONTIX_PANEL_CONFIG: join(stateDir, "panel.json"),
  PONTIX_ENV_FILE: join(stateDir, "pontix.env"),
  PONTIX_SECRETS_FILE: join(secretsDir, "secrets.json"),
  PONTIX_ACCOUNTS_FILE: join(stateDir, "accounts.json"),
  PONTIX_STATUS_FILE: join(stateDir, "status.json"),
  PONTIX_CONFIRMATIONS_FILE: join(stateDir, "confirmations.json"),
  PONTIX_LOCKS_DIR: join(stateDir, "locks"),
  PONTIX_FILES_DIR: filesDir,
};
// The panel shows the token from this file. When the operator set their own
// token, a file left by an earlier run holds one the server no longer accepts,
// so the panel is not pointed at it and shows a placeholder instead.
if ((process.env.PONTIX_HTTP_TOKEN ?? "").trim() === "") paths.PONTIX_HTTP_TOKEN_FILE = tokenFile;
if ((process.env.PONTIX_SECRET_KEY ?? "").trim() === "") paths.PONTIX_SECRET_KEY_FILE = keyFile;

// The panel-only image this one replaces kept its two files at the top of the
// volume. Move them into state/ once, so an upgrade keeps the enabled modules
// and the credential file instead of starting empty. Never overwrite: if state/
// already has the file, the old copy is left where it is for the operator.
for (const name of ["panel.json", "pontix.env"]) {
  const legacy = join(data, name);
  const current = join(stateDir, name);
  if (existsSync(legacy) && !existsSync(current)) {
    renameSync(legacy, current);
    console.log(`pontix-entrypoint: moved ${name} into ${stateDir}`);
  }
}

// With no panel file `pontix serve` runs every installed module, and on a fresh
// volume none has credentials, so it exits with "No module could start". An
// explicit empty choice keeps it up with `pontix_status` alone until the panel
// switches a module on. `wx` so an existing choice is never overwritten.
try {
  writeFileSync(paths.PONTIX_PANEL_CONFIG, '{ "enabled": [] }\n', { mode: 0o600, flag: "wx" });
} catch (error) {
  if (error?.code !== "EEXIST") throw error;
}

// The store file only appears on its first write, and `pontix login` refuses to
// sign in without one ("No credential store to write the credentials to"), so a
// fresh volume could never complete a browser sign-in from the panel. Seed an
// empty store in the format SecretStore reads; the salt is random per volume.
// `wx` so an existing store, and everything sealed in it, is never replaced.
try {
  const emptyStore = { version: 1, salt: randomBytes(16).toString("base64"), secrets: {} };
  writeFileSync(paths.PONTIX_SECRETS_FILE, `${JSON.stringify(emptyStore, null, 2)}\n`, { mode: 0o600, flag: "wx" });
} catch (error) {
  if (error?.code !== "EEXIST") throw error;
}

// The panel runs `pontix check --env-file <this>`, and a missing file fails
// every connection check before it starts. Credentials live in the store; this
// file only exists for values an operator chooses to keep as variables.
try {
  writeFileSync(paths.PONTIX_ENV_FILE, "", { mode: 0o600, flag: "wx" });
} catch (error) {
  if (error?.code !== "EEXIST") throw error;
}

// The sign-in browser's desktop (port 3000) is protected with a password that
// lives on a volume shared with the browser container. Created here, before the
// healthcheck can pass, because the browser service waits for this container to
// be healthy and reads the file once at its own start. Only when the volume is
// mounted, so the image stays usable on its own (a plain `docker run`).
const browserAuthDir = process.env.PONTIX_BROWSER_AUTH_DIR ?? "/browser-auth";
if (existsSync(browserAuthDir)) {
  const passwordFile = join(browserAuthDir, "password");
  // No trailing newline: the browser image copies the file's bytes into its
  // basic-auth password as they are, so a newline would become part of it.
  // 0o600 is enough, that image reads it as root.
  ensureSecret(passwordFile, () => randomBytes(24).toString("base64url"), { newline: false });
  // Where the panel finds the password to open the viewer already signed in.
  // An operator who set either keeps their choice.
  paths.PONTIX_LOGIN_VIEW_PASSWORD_FILE = process.env.PONTIX_LOGIN_VIEW_PASSWORD_FILE?.trim() || passwordFile;
  paths.PONTIX_LOGIN_VIEW_USER = process.env.PONTIX_LOGIN_VIEW_USER?.trim() || "pontix";
}

const base = { ...process.env, ...paths };
delete base.PONTIX_HTTP_TOKEN;

// The server never needs the panel's passphrase, and the panel never needs the
// token in its environment (it reads the file when it has to show it), so each
// process gets only its own secret.
const serverEnv = { ...base, PONTIX_HTTP_TOKEN: token };
delete serverEnv.PONTIX_PANEL_PASSPHRASE;
const panelEnv = base;

const children = [
  ["pontix serve", spawn(process.execPath, ["/app/packages/cli/dist/index.js", "serve", "--http", "--http-host", "0.0.0.0", "--http-port", "7800"], { env: serverEnv, stdio: "inherit" })],
  ["panel", spawn(process.execPath, ["/app/packages/panel/dist/index.js"], { env: panelEnv, stdio: "inherit" })],
];
for (const [name, child] of children) console.log(`pontix-entrypoint: started ${name} (pid ${child.pid})`);

let stopping = false;
let exitCode = 0;

function stopAll(signal) {
  stopping = true;
  for (const [, child] of children) if (child.exitCode === null && child.signalCode === null) child.kill(signal);
}

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => stopAll(signal));

let remaining = children.length;
const settled = new Set();
/** Counts a child as finished once, whether it exited or never started. */
function settle(child) {
  if (settled.has(child)) return;
  settled.add(child);
  if (--remaining === 0) process.exit(exitCode);
}
for (const [name, child] of children) {
  child.on("exit", (code, signal) => {
    if (!stopping) {
      // One half without the other is a broken install, not a degraded one:
      // exit so the restart policy brings both back.
      console.error(`pontix-entrypoint: ${name} exited (${signal ?? code}); stopping the other`);
      exitCode = 1;
      stopAll("SIGTERM");
    } else if (code !== 0 && code !== null && exitCode === 0 && signal === null) {
      exitCode = code;
    }
    settle(child);
  });
  child.on("error", (error) => {
    console.error(`pontix-entrypoint: could not start ${name}: ${error.message}`);
    exitCode = 1;
    stopAll("SIGTERM");
    // A child that failed to spawn emits no "exit", so count it here or the
    // container would wait forever instead of exiting for its restart policy.
    if (child.pid === undefined) settle(child);
  });
}
