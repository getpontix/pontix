#!/usr/bin/env node
import { createFileStoreHost, qualifiedToolName, serveAdapters, serveHttp } from "@pontix/mcp-runtime";
import {
  createLogger,
  accountSlot,
  defaultAccountsPath,
  defaultSecretsPath,
  discoverAccounts,
  isAccountName,
  namedAccounts,
  primaryAccount,
  readAccounts,
  setPrimaryAccount,
  SecretStore,
  resolveSecretKey,
  defaultKeyFilePath,
  type Adapter,
  type AdapterSession,
  type LogLevel,
  type ThirdPartyConsent,
} from "@pontix/core";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readAllowWrites } from "./allow-writes.js";
import { capture, formatReport, writeCollapsed } from "./capture.js";
import { checkModule, type CheckReport } from "./check.js";
import { readPanelChoice, readThirdPartyConsent, selectEnabled } from "./enabled.js";
import { runLogin } from "./login.js";
import { storeFor } from "./store.js";
import { formatSummary } from "./summary.js";
import { cliVersion } from "./version.js";
import { panelStamp, watchEnabled } from "./watch-enabled.js";
import { watchModuleLayer } from "./watch-layer.js";
import { discoverAdapterIds, adapterMappersPath, describeCliInstall, describeInstall, installHint, loadAdapter, loadAdapterEntry, type AdapterEntry } from "./registry.js";

const USAGE = `pontix — MCP connectors for services without an official API

Usage:
  pontix capture <module> [--account <name>] [--write | --json] [--mappers <path>]
                  [--env-file <path>] [--secrets-file <path>]
                  [--secret-key-file <path>] [--accounts-file <path>]
  pontix serve [<module>...] [--allow-writes[=<name>[,<name>...]]]
                [--allow-third-party-data]
                [--rpm <n>] [--log-level <level>] [--env-file <path>]
                [--status-file <path>] [--secrets-file <path>]
                [--secret-key-file <path>] [--accounts-file <path>]
                [--http] [--http-host <host>] [--http-port <n>]
  pontix check <module> [--account <name>] [--env-file <path>]
                [--secrets-file <path>] [--secret-key-file <path>]
                [--accounts-file <path>]
  pontix login <module> [--io=json] [--lang <code>] [--port <n>] [--account <name>] [--env-file <path>]
                [--secrets-file <path>] [--secret-key-file <path>]
                [--accounts-file <path>]
  pontix accounts list <module> [--env-file <path>] [--secrets-file <path>]
                [--secret-key-file <path>] [--accounts-file <path>]
  pontix accounts primary <module> <name> [--accounts-file <path>]
                [--env-file <path>] [--secrets-file <path>]
                [--secret-key-file <path>]
  pontix inspect [<module>...] [--summary]
  pontix --version

Write-capable tools are off unless allowed. --allow-writes alone allows every
one; --allow-writes=<name>[,<name>...] allows only those named, where a name is
a module id (gcal) or one tool (gcal_create_event), mixed freely. Add :<account>
to limit a name to one account: --allow-writes=wallapop:work or
--allow-writes=gcal_create_event:personal. Without it, every account of that
module may write. A name that matches nothing installed is reported at startup.
The names go after an equals sign: --allow-writes gcal would be read as a module
to serve.

One module can serve several accounts of the same service. The primary account
is configured as always; another is stored under --account <name> (pontix login
gcal --account work) or read from FIELD__WORK style variables, and every tool
then takes an optional account argument. --account on login, check and capture
picks which one the command is about. Names: lowercase letters and digits,
starting with a letter. pontix accounts primary <module> <name> names the
primary account (principal until chosen; "default" still means it), kept in --accounts-file,
PONTIX_ACCOUNTS_FILE, or ~/.config/pontix/accounts.json.

With no module named, serve loads every module installed alongside pontix and
exposes them all through one MCP entry. Name one or more to narrow it.

Credentials come from the environment, or from a file named with --env-file.
No file is read implicitly. See .env.example.

While serving, what each module did is published to --status-file, which is how
the panel and anything else find out why a call failed.
`;

async function main(argv: readonly string[]): Promise<void> {
  const [command, ...rest] = argv;

  if (command === undefined || command === "--help" || command === "-h") {
    process.stdout.write(USAGE);
    return;
  }

  if (command === "--version" || command === "-v") {
    process.stdout.write(`${cliVersion()}\n`);
    return;
  }

  const { named, flags } = partition(rest);

  loadCredentialFile(flags);

  if (command === "inspect") {
    // stdout is free here: inspect does not speak MCP.
    // The default is the panel's contract. --summary is for a person.
    const inspected = await inspect(named);
    process.stdout.write(
      flags.includes("--summary")
        ? `${formatSummary(inspected as Parameters<typeof formatSummary>[0])}\n`
        : `${JSON.stringify(inspected, null, 2)}\n`,
    );
    return;
  }

  if (command === "check") {
    const report = await runCheck(named, flags);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    // Non-zero when the connector cannot be used, so a script or a shell can
    // act on it. The verdict is in the payload either way.
    if (!report.ok) process.exitCode = 1;
    return;
  }

  if (command === "accounts") {
    await runAccounts(named, flags);
    return;
  }

  if (command === "capture") {
    await runCapture(named, flags);
    return;
  }

  if (command === "login") {
    const code = await runLogin(named, flags, {
      openStore: () => openCredentialStore(flags, true),
      ...(named.length === 1 ? accountDeps(flags, named[0] as string) : {}),
    });
    if (code !== 0) process.exitCode = code;
    return;
  }

  if (command !== "serve") {
    throw new Error(`Unknown command "${command}".`);
  }

  const logLevel = (readFlag(flags, "--log-level") as LogLevel | undefined) ?? "info";
  // One key for every connector, from one place. A file rather than a variable
  // once more than one process needs it: `serve` is spawned by an MCP client
  // and the panel is started by hand, and the same 64 characters written into
  // two configurations drift apart eventually.
  const secretsPath =
    readFlag(flags, "--secrets-file") ??
    process.env["PONTIX_SECRETS_FILE"] ??
    defaultSecretsPath(homedir());
  const secretKey = resolveKey(flags, secretsPath);

  const shared = {
    // Bare opens every write tool; `=<name>[,<name>]` opens only what it names.
    // A parser of its own, because `includes` never matches the `=` form.
    allowWrites: readAllowWrites(flags),
    // Off unless asked for. What a tool returns goes to a model provider, and
    // a third party's name cannot be taken back once it has.
    allowThirdPartyData: flags.includes("--allow-third-party-data"),
    requestsPerMinute: readNumberFlag(flags, "--rpm"),
    logLevel,
    statusFile:
      readFlag(flags, "--status-file") ??
      process.env["PONTIX_STATUS_FILE"] ??
      join(homedir(), ".config", "pontix", "status.json"),
    // Where a connector's stored files go and how long they stay; see `AdapterContext.files`.
    files: createFileStoreHost({
      env: process.env,
      home: homedir(),
      warn: (message, fields) => process.stderr.write(`${message}: ${JSON.stringify(fields)}\n`),
    }),
    // Where connectors that allow one live session per account keep their locks.
    locksDir: process.env["PONTIX_LOCKS_DIR"] ?? join(homedir(), ".config", "pontix", "locks"),
    version: cliVersion(),
    // Where the primary account of each module is named, read by the runtime.
    accountsPath: resolveAccountsPath(flags),
    // One key for every connector, instead of one variable per field. Read
    // before the environment; with no key, the environment is the only source
    // and nothing changes.
    secretsPath,
    ...(secretKey === undefined ? {} : { secretKey }),
  };
  const { adapters, loadedEntries, enabled, follow, since, thirdPartyConsent } = await resolveModules(named, logLevel);
  const serveOptions = { ...shared, thirdPartyConsent, ...(enabled === undefined ? {} : { enabled }) };
  // The panel's choice is followed only when nothing was named: naming modules
  // is the escape hatch from the panel, so the panel does not get to change them
  // afterwards either.
  const watch = (served: {
    setEnabled: (ids: readonly string[]) => Promise<void>;
    setThirdPartyConsent: (consent: ThirdPartyConsent) => Promise<void>;
    replaceModule: (id: string, adapter: Adapter<AdapterSession>) => Promise<void>;
    addModule: (adapter: Adapter<AdapterSession>) => Promise<void>;
    removeModule: (id: string) => Promise<void>;
  }): (() => void) => {
    // What the server has loaded. The layer may add and remove connectors while
    // it runs, and the panel's choice can only select from what is here now.
    const installed = new Set(adapters.map((adapter) => adapter.id));
    // Connectors come and go only when the panel's choice is followed: naming
    // modules on the command line fixes the set for the life of the process.
    const growing = follow !== undefined && enabled !== undefined;
    // Independent of the panel's choice: even modules named on the command line
    // run the layer's version when the process starts, so they follow it too.
    const stopLayer = watchModuleLayer({
      loaded: loadedEntries,
      replaceModule: served.replaceModule,
      ...(growing
        ? {
            addModule: async (id: string, adapter: Adapter<AdapterSession>) => {
              await served.addModule(adapter);
              installed.add(id);
            },
            removeModule: async (id: string) => {
              await served.removeModule(id);
              installed.delete(id);
            },
          }
        : {}),
      logger: createLogger(logLevel, "pontix"),
    });
    const stopPanel =
      follow === undefined || enabled === undefined
        ? () => undefined
        : watchEnabled({
            installed: () => [...installed],
            applied: enabled,
            ...(since === undefined ? {} : { since }),
            setEnabled: served.setEnabled,
            thirdPartyConsent,
            setThirdPartyConsent: served.setThirdPartyConsent,
            logger: createLogger(logLevel, "pontix"),
          });
    return () => {
      stopLayer();
      stopPanel();
    };
  };

  if (!flags.includes("--http")) {
    const served = await serveAdapters(adapters, serveOptions);
    watch(served);
    return;
  }

  // Over HTTP the hub outlives no parent process, so it says where it is and
  // then stays up. Anything that is not loopback needs PONTIX_HTTP_TOKEN —
  // `serveHttp` refuses otherwise, and the refusal explains why.
  const hub = await serveHttp(adapters, {
    ...serveOptions,
    host: readFlag(flags, "--http-host") ?? process.env["PONTIX_HTTP_HOST"] ?? "127.0.0.1",
    port: readNumberFlag(flags, "--http-port") ?? readPort(process.env["PONTIX_HTTP_PORT"]) ?? 7800,
    ...(process.env["PONTIX_HTTP_TOKEN"] === undefined
      ? {}
      : { token: process.env["PONTIX_HTTP_TOKEN"] }),
    ...(process.env["PONTIX_HTTP_ALLOWED_HOSTS"] === undefined
      ? {}
      : { allowedHosts: process.env["PONTIX_HTTP_ALLOWED_HOSTS"].split(",").map((h) => h.trim()) }),
  });

  const stopWatching = watch(hub);
  const address = await hub.listen();
  process.stdout.write(
    `pontix serving MCP over HTTP on http://${address.host}:${address.port}\n` +
      `  streamable HTTP  /mcp     (Alexa+, current MCP clients)\n` +
      `  server-sent      /sse     (Home Assistant)\n` +
      `  liveness         /health\n`,
  );

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      stopWatching();
      void hub.close().finally(() => process.exit(0));
    });
  }
}

/**
 * Learns a connector's real field names from one live call.
 *
 * The one thing that turns `*.hypothesis.json` into a working connector, and
 * the one command here that touches a real account — so it is read-only, it is
 * rate limited hard, and it records key names only. A response carries the
 * operator's name, address and payment details; none of that is observed to
 * learn that a field is called `customer_id`.
 */
/**
 * Logs in once and says whether it worked.
 *
 * The same credential resolution `serve` uses — store first, environment as
 * the fallback — so a check answers about the credentials that would actually
 * be served, not about a different set the command happened to read.
 */
async function runCheck(named: readonly string[], flags: readonly string[]): Promise<CheckReport> {
  const id = named[0];
  if (id === undefined) throw new Error("Name the module to check: pontix check <module>");

  const store = openCredentialStore(flags);

  const logLevel = (readFlag(flags, "--log-level") as LogLevel | undefined) ?? "error";
  const adapter = await loadAdapter(id);
  return checkModule(adapter, process.env, store, logLevel, resolveAccountFlag(flags, id, adapter).slot, store);
}

/**
 * The credential store, if one can be opened: the file named by --secrets-file,
 * then PONTIX_SECRETS_FILE, then the default location, opened with the key from
 * --secret-key-file or the environment.
 *
 * One function for every command that resolves credentials, so `check` and
 * `capture` cannot drift apart again (`capture` once read the environment only
 * and failed on a machine whose store `check` read fine). Undefined with no key
 * or no file, which leaves the environment as the only source.
 */
function openCredentialStore(flags: readonly string[], create = false): SecretStore | undefined {
  const secretsPath = resolveSecretsPath(flags);
  const secretKey = resolveKey(flags, secretsPath);
  return storeFor(secretsPath, secretKey, create);
}

/**
 * The store key for every command: the variable, --secret-key-file or
 * PONTIX_SECRET_KEY_FILE, then `~/.config/pontix.key` when it exists. The last
 * is what the READMEs tell people to create, so a plain terminal finds it
 * without exporting anything.
 */
function resolveKey(flags: readonly string[], secretsPath: string): string | undefined {
  return resolveSecretKey({
    key: process.env["PONTIX_SECRET_KEY"],
    keyFile: readFlag(flags, "--secret-key-file") ?? process.env["PONTIX_SECRET_KEY_FILE"],
    secretsPath,
    defaultKeyFile: defaultKeyFilePath(homedir()),
  });
}

function resolveSecretsPath(flags: readonly string[]): string {
  return (
    readFlag(flags, "--secrets-file") ??
    process.env["PONTIX_SECRETS_FILE"] ??
    defaultSecretsPath(homedir())
  );
}

/** Where the primary account names live: --accounts-file, PONTIX_ACCOUNTS_FILE, then beside panel.json. */
function resolveAccountsPath(flags: readonly string[]): string {
  return (
    readFlag(flags, "--accounts-file") ??
    process.env["PONTIX_ACCOUNTS_FILE"] ??
    defaultAccountsPath(homedir())
  );
}

/**
 * The account `--account` names, as resolution wants it.
 *
 * `slot` is undefined for the primary account (and when the flag is absent),
 * which is how every command behaves exactly as it did before accounts
 * existed. A name that cannot be an account is a usage error here, before any
 * credential is read.
 */
function resolveAccountFlag(
  flags: readonly string[],
  module: string,
  /** What the module declares, to find accounts that live in the environment; the store alone when absent. */
  adapter?: Adapter<AdapterSession>,
): { slot: string | undefined } {
  const name = readFlag(flags, "--account");
  if (name === undefined) return { slot: undefined };
  if (!isAccountName(name)) {
    throw new Error(
      `--account "${name}" is not an account name. Use lowercase letters and digits, starting with a letter, up to 24 (for example work).`,
    );
  }
  // The names that exist decide two things: whether `principal` is already
  // taken (so the primary is still `default`) and whether `default` is a real
  // account rather than the primary's old name.
  const others = namedAccounts(module, adapter?.credentials ?? { fields: [] }, process.env, openCredentialStore(flags));
  const primary = primaryAccount(readAccounts(resolveAccountsPath(flags)), module, others);
  return { slot: accountSlot(name, primary, others.filter((account) => account !== primary)) };
}

function accountDeps(flags: readonly string[], module: string): { account?: string } {
  const { slot } = resolveAccountFlag(flags, module);
  return slot === undefined ? {} : { account: slot };
}

/**
 * `pontix accounts list <module>` and `pontix accounts primary <module> <name>`.
 *
 * Listing reads the store and the environment the way `serve` discovers
 * accounts, so what it prints is what would be served. Naming the primary
 * account changes a label in `accounts.json` and no secret.
 */
async function runAccounts(named: readonly string[], flags: readonly string[]): Promise<void> {
  const [action, id, name] = named;
  if ((action !== "list" && action !== "primary") || id === undefined) {
    throw new Error("Usage: pontix accounts list <module> | pontix accounts primary <module> <name>");
  }
  const adapter = await loadAdapter(id);
  const path = resolveAccountsPath(flags);
  const store = openCredentialStore(flags);
  const primary = primaryAccount(readAccounts(path), id, namedAccounts(adapter.id, adapter.credentials, process.env, store));
  const found = discoverAccounts(adapter.id, adapter.credentials, process.env, store, primary);

  if (action === "list") {
    process.stdout.write(
      `${JSON.stringify({ module: adapter.id, accounts: found.map((account) => ({ name: account, primary: account === primary })) }, null, 2)}\n`,
    );
    return;
  }

  if (name === undefined) throw new Error("Name the primary account: pontix accounts primary <module> <name>");
  setPrimaryAccount(path, adapter.id, name, found.filter((account) => account !== primary));
  process.stdout.write(`The primary account of ${adapter.id} is now "${name}".\n`);
}

async function runCapture(named: readonly string[], flags: readonly string[]): Promise<void> {
  if (named.length !== 1) {
    throw new Error("Name exactly one module: pontix capture mercadona [--write]");
  }

  const logLevel = (readFlag(flags, "--log-level") as LogLevel | undefined) ?? "warn";
  const id = named[0] as string;
  const adapter = await loadAdapter(id);
  const store = openCredentialStore(flags);
  const report = await capture(adapter, process.env, logLevel, store, resolveAccountFlag(flags, id, adapter).slot, store);
  if (flags.includes("--json")) {
    // The panel's read-only confirmation: one JSON document, and never a file
    // written, so a machine reader cannot be handed a mappers rewrite.
    if (flags.includes("--write")) throw new Error("--json only reports; it cannot be combined with --write.");
    process.stdout.write(`${JSON.stringify(report)}\n`);
    return;
  }
  process.stdout.write(`${formatReport(report)}\n`);

  if (!flags.includes("--write")) return;

  const path = readFlag(flags, "--mappers") ?? adapterMappersPath(id);
  const outcome = writeCollapsed(path, readFileSync(path, "utf8"), report.fields);
  process.stdout.write(
    outcome === "collapsed"
      ? `\ncollapsed candidate lists in ${path}\n`
      : `\nnothing to collapse: every candidate list in ${path} already holds the one spelling that matched, ` +
          `so the file was left untouched\n`,
  );
}

/** A port from the environment, or nothing. An unusable value is an error. */
function readPort(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 65535) {
    throw new Error(`PONTIX_HTTP_PORT must be a port number, got "${raw}"`);
  }
  return value;
}

/**
 * Loads the modules, and says which of them to serve.
 *
 * Naming modules on the command line always wins — it is the escape hatch when
 * the panel is unavailable or wrong — and fixes the set for the life of the
 * process. Otherwise every installed module is loaded and the panel's choice
 * picks the ones to serve, now and as it changes: with no choice recorded
 * everything installed runs, as it did before the panel existed. Loading is not
 * serving; a module that is switched off is imported and opens nothing.
 *
 * A module named explicitly and missing is a usage error. One that was merely
 * discovered and fails to import is a broken install, so it is reported and
 * skipped rather than taking the whole hub down with it.
 */
async function resolveModules(
  named: readonly string[],
  logLevel: LogLevel,
): Promise<{
  adapters: Adapter<AdapterSession>[];
  /** The entrypoint each of them was imported from: what the layer's watcher compares against. */
  loadedEntries: ReadonlyMap<string, AdapterEntry>;
  /** Absent when every adapter loaded is to be served. */
  enabled?: readonly string[];
  /** Present when the panel's choice should be followed while serving. */
  follow?: true;
  /** The panel file's stamp from before it was read, so the watcher misses no change after it. */
  since?: string;
  /** What the panel recorded as allowed for tools that return other people's data. */
  thirdPartyConsent: ThirdPartyConsent;
}> {
  if (named.length > 0) {
    // Not watched in this mode, so read once. Naming modules escapes the
    // panel's choice of modules, not its consent for what they return.
    const loaded = await Promise.all(named.map((id) => loadAdapterEntry(id)));
    return {
      adapters: loaded.map((one) => one.adapter),
      loadedEntries: new Map(named.map((id, index) => [id, loaded[index]!.entry])),
      thirdPartyConsent: readThirdPartyConsent(),
    };
  }

  const discovered = discoverAdapterIds();
  if (discovered.length === 0) {
    throw new Error(`No modules installed. Try: ${installHint("@pontix/adapter-duin")}`);
  }

  const logger = createLogger(logLevel, "pontix");
  const adapters: Adapter<AdapterSession>[] = [];
  const loadedEntries = new Map<string, AdapterEntry>();
  for (const id of discovered) {
    try {
      const loaded = await loadAdapterEntry(id);
      adapters.push(loaded.adapter);
      loadedEntries.set(id, loaded.entry);
    } catch (error) {
      logger.warn("skipping a module that could not be loaded", {
        module: id,
        problem: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Stamped before the read, and handed to the watcher: importing adapters and
  // starting modules take long enough for a switch to land in between.
  const since = panelStamp();
  // An empty choice is a choice: the server runs with `pontix_status` alone, so
  // that switching a module on in the panel is enough to bring it up.
  const choice = readPanelChoice();
  const enabled = selectEnabled(
    adapters.map((adapter) => adapter.id),
    choice.state === "chosen" ? choice.ids : undefined,
  );
  if (enabled.length === 0) {
    logger.warn("no module is enabled; enable one in the control panel and it will start without a restart", {
      installed: discovered.join(", "),
    });
  }
  return { adapters, loadedEntries, enabled, follow: true, since, thirdPartyConsent: choice.state === "chosen" ? choice.consent : {} };
}

/**
 * Reports the modules a catalogue can describe, and the ones it cannot.
 *
 * A discovered module that failed to load used to reject the whole command.
 * The panel reads this output and never imports adapter code, so one broken
 * connector left it with nothing to show at all — not the fault, not the other
 * connectors, just a blank list. `serve` had the tolerance and this did not.
 *
 * A failure is reported under `unavailable`, deliberately not among `modules`.
 * Every entry there carries credentials and tools, and a half-filled one would
 * be a crash waiting in whatever renders it; an id that never became a module
 * does not belong in a list of modules. The key is absent when nothing failed,
 * so the ordinary answer is exactly what it has always been.
 *
 * Naming modules still fails loudly. Asking about one module and getting a
 * shorter list back is not an answer — the same rule `serve` follows, for the
 * same reason.
 */
async function inspect(named: readonly string[]): Promise<unknown> {
  if (named.length > 0) {
    return { modules: await Promise.all(named.map((id) => describeModule(id))) };
  }

  // Described together, not one after another. The tolerance is about one
  // module not deciding for the others, and awaiting each import in turn would
  // make the panel's wait grow with every connector installed — a cost the old
  // Promise.all never had. Each id answers for itself, so nothing rejects and
  // the order is still the order discovery returned.
  const described = await Promise.all(
    discoverAdapterIds().map(async (id) => {
      try {
        return { id, module: await describeModule(id) };
      } catch (error) {
        return { id, problem: error instanceof Error ? error.message : String(error) };
      }
    }),
  );

  const modules: Awaited<ReturnType<typeof describeModule>>[] = [];
  const unavailable: UnavailableModule[] = [];
  for (const entry of described) {
    if ("module" in entry) modules.push(entry.module);
    else unavailable.push({ id: entry.id, problem: entry.problem });
  }

  // Where the CLI itself lives: the panel installs a not-yet-present connector
  // beside it, since that is where adapters are resolved from.
  const cli = describeCliInstall();
  return unavailable.length === 0 ? { modules, cli } : { modules, cli, unavailable };
}

/**
 * An id that was discovered and could not be made into a module.
 *
 * Part of the output contract: the panel reads this to tell "not installed"
 * apart from "installed and broken", which are two different things to do
 * something about.
 */
interface UnavailableModule {
  readonly id: string;
  readonly problem: string;
}

/** Everything a catalogue needs about one module, asked of the adapter itself. */
async function describeModule(id: string) {
  const adapter = await loadAdapter(id);
  return {
    id: adapter.id,
    // Where it came from, so a panel can say a newer version exists and how to
    // get it. Keyed by the id asked for, which is the one that resolved.
    ...describeInstall(id),
    displayName: adapter.displayName,
    homepage: adapter.homepage,
    sourceKind: adapter.sourceKind,
    category: adapter.category,
    // Absent on purpose when the service is not national — a connector that
    // works the same anywhere has no country, and a blank is the honest way
    // to say so.
    ...(adapter.country === undefined ? {} : { country: adapter.country }),
    // Absent means the field names are still guesses, which is what a person
    // needs to know before enabling anything.
    ...(adapter.verifiedAt === undefined ? {} : { verifiedAt: adapter.verifiedAt }),
    // Absent when the connector has no browser sign-in. Emitted exactly as
    // declared: it is URLs, scopes and credential field names, and the panel
    // runs the flow from it without ever loading the adapter.
    ...(adapter.oauth === undefined ? {} : { oauth: adapter.oauth }),
    // Whether `pontix login --io=json` has something to run: a panel offers a
    // Connect button from this without loading the adapter. A browser sign-in
    // declared as data counts: `pontix login` runs it the same way, and the
    // panel needs to know nothing of the difference.
    ...(adapter.interactiveLogin === undefined && adapter.browserLogin === undefined ? {} : { interactiveLogin: true }),
    // Which of those runs in a browser: the panel opens the sign-in browser for
    // these with the click that starts them, and never for a QR or a code.
    ...(adapter.browserLogin === undefined ? {} : { browserLogin: true }),
    credentials: adapter.credentials.fields.map((field) => ({
      // The logical name the adapter reads (`context.credentials["email"]`)
      // and the variable that can supply it are two different things, and the
      // credential store is keyed by the first.
      name: field.name,
      env: field.env,
      required: field.required,
      secret: field.secret,
      description: field.description,
      // Present only when the login produces it, so the panel can show it as
      // set or unset without offering an input.
      ...(field.setBy === undefined ? {} : { setBy: field.setBy }),
      // Env-only stub override: reported so a front end can leave it out.
      ...(field.testOnly === undefined ? {} : { testOnly: true }),
    })),
    tools: adapter.tools.map((tool) => ({
      name: qualifiedToolName(adapter.id, tool.name),
      // Declared, so the panel can show it and a person can weigh it before
      // enabling anything.
      ...(tool.thirdPartyData === undefined ? {} : { thirdPartyData: tool.thirdPartyData }),
      // For interfaces a person reads. A model reads `description`.
      ...(tool.descriptions === undefined ? {} : { descriptions: tool.descriptions }),
      readOnly: tool.readOnly,
      description: tool.description,
    })),
  };
}

/**
 * Reads credentials from a file the operator NAMED, so they need not sit in an
 * MCP client's config. An implicit `./.env` would let whatever directory you run
 * from set a variable you did not — an adapter's base URL among them — and send
 * a login carrying real credentials elsewhere. The environment still wins.
 */
function loadCredentialFile(argv: readonly string[]): void {
  const path = readFlag(argv, "--env-file");
  if (path !== undefined) process.loadEnvFile(path);
}

/** The flags that take a value. Everything else is a switch. */
const VALUE_FLAGS = new Set([
  "--lang",
  "--port",
  "--mappers",
  "--env-file",
  "--log-level",
  "--rpm",
  "--status-file",
  "--secrets-file",
  "--secret-key-file",
  "--accounts-file",
  "--account",
  "--http-host",
  "--http-port",
]);

/**
 * Separates module ids from options. Splitting at the first dashed token
 * dropped every id that came after a flag, so `serve --env-file x mercadona`
 * silently served *every* installed module — and the recommended invocation
 * puts the flag first. A value-taking flag consumes exactly one token.
 */
function partition(argv: readonly string[]): { named: string[]; flags: string[] } {
  const named: string[] = [];
  const flags: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) continue;
    if (!token.startsWith("--")) {
      named.push(token);
      continue;
    }

    flags.push(token);
    if (!VALUE_FLAGS.has(token)) continue;

    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`${token} expects a value.`);
    flags.push(value);
    index += 1;
  }

  return { named, flags };
}

function readFlag(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;

  // Past the end this is undefined, and when the value was forgotten it is the
  // next flag. Taking either for a value turns a typo into a strange failure.
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${flag} expects a value.`);
  return value;
}

function readNumberFlag(argv: readonly string[], flag: string): number | undefined {
  const raw = readFlag(argv, flag);
  if (raw === undefined) return undefined;

  // `Number("abc")` is NaN, and a NaN reaching the rate limiter used to spin
  // the process in a hot loop with no output at all. Reject it here instead.
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${flag} expects a number, got "${raw}".`);
  return value;
}

// `pontix inspect | head` closes the pipe while the rest is still being written.
// That is the reader being done, not a failure: stop caring about stdout, and
// leave the command's own exit code alone, so a real failure still shows.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error;
});

main(process.argv.slice(2)).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  // Exiting from inside the write can truncate it: a write to a pipe is
  // asynchronous, so anyone piping pontix's output would lose the reason it
  // failed. Wait for the flush, then exit.
  process.stderr.write(`${message}\n`, () => process.exit(1));
});
