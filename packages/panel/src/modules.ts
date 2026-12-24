import { readDescriptions } from "./descriptions.js";
import { isFetchableIconUrl } from "./icon-fetch.js";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { homedir } from "node:os";
import { promisify } from "node:util";
import {
  accountEnvName,
  accountSlot,
  defaultAccountsPath,
  discoverAccounts,
  namedAccounts,
  primaryAccount,
  readAccounts,
  readBrowserOrigins,
  readHumanCheck,
  type HumanCheckSpec,
  MAX_BROWSER_AUTH_HOSTS,
} from "@pontix/core";
import { ID, bareToolName, consentState, type ConsentState, type PanelConfig } from "./config.js";
import {
  needsConfirmation,
  readConfirmations,
  recordConfirmation,
  runCapture,
  type FieldConfirmation,
} from "./confirmations.js";
import { OFFICIAL_PACKAGE } from "./updates.js";
import { permissionView, type AccountAccess, type PanelPermissions } from "./permissions.js";
import { readActivity } from "./status.js";

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

const run = promisify(execFile);

/**
 * The adapter's `OAuthSpec`, restated rather than imported: this file never
 * loads adapter code, and a type import from core would couple the panel's
 * contract to a package it otherwise does not need. `pontix inspect` is the
 * contract, and the CLI's contract test pins its shape.
 */
export interface PanelOAuth {
  readonly authorizationUrl: string;
  readonly tokenUrl: string;
  readonly scopes: readonly string[];
  readonly clientIdField?: string;
  readonly clientId?: string;
  readonly redirectUri?: string;
  readonly clientSecretField?: string;
  readonly refreshTokenField: string;
  readonly extraAuthorizationParams?: Readonly<Record<string, string>>;
}

/** One declared credential field of one account: whether it is set, never its value. */
export interface PanelCredential {
  readonly env: string;
  readonly name: string;
  readonly required: boolean;
  readonly secret: boolean;
  /** `"login"` when the connector's login produces the value; shown as set or unset, never typed. */
  readonly setBy?: "login";
  /**
   * `"serverUrl"` when this is the address of a service the person hosts. Only
   * that known marker passes; an older CLI says nothing and the field is plain.
   */
  readonly kind?: "serverUrl";
  readonly set: boolean;
  /** True when the value lives in the panel's store rather than the environment. */
  readonly storedHere?: boolean;
}

/** One account of a module. The primary one is stored and configured as it always was. */
export interface PanelAccount {
  readonly name: string;
  readonly primary: boolean;
  readonly credentials: readonly PanelCredential[];
}

/** What the panel shows for one module. Never a credential value. */
export interface PanelModule {
  readonly id: string;
  readonly displayName: string;
  readonly homepage: string;
  readonly sourceKind: string;
  readonly category: string;
  /** Where the service's own icon lives (`pontix.icon`), when `inspect` says and it is fetchable. */
  readonly icon?: string;
  /**
   * The https origins the connector runs data calls in a real browser on, when `inspect` says.
   * Only read to decide whether its icon may be fetched through that browser.
   */
  readonly browserOrigins?: readonly string[];
  /** The adapter package's own description, when `inspect` is new enough to say. */
  readonly description?: string;
  /** `pontix.descriptions`: one short sentence per locale, when `inspect` is new enough to say. */
  readonly descriptions?: Readonly<Record<string, string>>;
  /** The npm package this connector ships as, when `inspect` is new enough to say. */
  readonly package?: string;
  /** Its installed version. Absent when `inspect` predates it or the manifest is unreadable. */
  readonly version?: string;
  /**
   * `npm` is a copy a package manager installed; `checkout` is a directory of
   * this repository. Decides how an update is applied, so it is never guessed
   * here: absent means "do not claim either".
   */
  readonly install?: "npm" | "checkout" | "layer";
  /**
   * For `layer` only: the one earlier version the module layer still keeps, which
   * the panel can go back to. Absent when none is kept or `inspect` cannot read it.
   */
  readonly previousVersion?: string;
  /** For `layer` only: the layer holds the only copy of this connector, so it was installed from the panel and can be uninstalled. */
  readonly layerOnly?: true;
  /**
   * The directory whose `node_modules` holds this package, for an npm install.
   * Where an update runs; derived by the CLI from the package's real path.
   */
  readonly installRoot?: string;
  /**
   * ISO 3166-1 alpha-2, when the connector declares one.
   *
   * Absent means the service is not national, not that nobody filled it in, so
   * anything grouping by country must keep showing a module that has none.
   */
  readonly country?: string;
  /** Absent when no live account has confirmed this connector's field names. */
  readonly verifiedAt?: string;
  /**
   * What a read-only capture against this install's own account found, when one
   * ran. Separate from `verifiedAt`: that is the maintainer's claim about the
   * connector, this is a fact about this install.
   */
  readonly confirmation?: FieldConfirmation;
  /**
   * A confirmation is running right now. Set by the server from what it holds in
   * memory, never by `listModules`, so a list read in a test or a script is
   * about what is on disk and nothing else.
   */
  readonly confirming?: true;
  /**
   * How a browser signs in to this connector, when it can.
   *
   * Absent means the connector authenticates with something the operator
   * pastes, so the presence of the key is what decides whether to offer a
   * sign-in. It names credential fields and never holds a value.
   */
  readonly oauth?: PanelOAuth;
  /**
   * The human check the connector's site may ask the owner for, when `inspect`
   * says and it is valid for the connector's origins. Never a credential.
   */
  readonly humanCheck?: HumanCheckSpec;
  /**
   * The connector's latest call failed because the site wanted that check, and
   * it has not been passed since. Set by the server from the activity file and
   * what it holds in memory, never by `listModules`.
   */
  readonly humanCheckNeeded?: true;
  /**
   * The https origin of the site whose sign-in this connector reads from the
   * Pontix browser (its `browserAuth`), when `inspect` says and it is one of the
   * connector's declared `browserOrigins`. Only a page to open, never a credential.
   */
  readonly browserSignIn?: string;
  /** Other https origins that same sign-in passes through (an OAuth host): a page there is the sign-in tab. */
  readonly browserSignInOrigins?: readonly string[];
  /** True when `pontix login <id> --io=json` can sign in to this connector. */
  readonly interactiveLogin?: true;
  /** True when that sign-in runs in a browser, so the panel opens the sign-in browser for it. */
  readonly browserLogin?: true;
  readonly enabled: boolean;
  /** True when every required variable this module declares is present. */
  readonly configured: boolean;
  /** The primary account's fields, as they were before accounts existed. */
  readonly credentials: readonly PanelCredential[];
  /** Every account, the primary one first. Always has at least the primary. */
  readonly accounts: readonly PanelAccount[];
  readonly tools: readonly {
    name: string;
    readOnly: boolean;
    /**
     * The adapter's own words, written for a model.
     *
     * Shown here as the adapter wrote it, in English, even when the panel is in
     * another language: it is the tool's contract with a model and not the
     * panel's copy to translate. The panel shortens it for the table and keeps
     * the whole thing on hover.
     */
    description: string;
    /**
     * The same thing per locale, when the adapter wrote it.
     *
     * A missing locale falls back to `description`: an English sentence beats a
     * blank cell, and the panel is not the place to invent a translation.
     */
    descriptions?: Readonly<Record<string, string>>;
    /** Kinds of other people's data this tool can return, when it can. */
    thirdPartyData?: readonly string[];
    /**
     * Whether the operator has agreed to this tool's kinds. Present only on a
     * tool that declares `thirdPartyData`; `stale` means a kind was added since.
     */
    consent?: ConsentState;
    /** The adapter's own name for the tool, which is what the consent endpoint takes. */
    consentKey?: string;
    /** `flag` when the server runs with `--allow-third-party-data`, which allows every such tool whatever was agreed. */
    thirdPartyFlag?: true;
    /** What the permission rules do with this tool on each account, the primary first. */
    access?: readonly AccountAccess[];
  }[];
  /** The connector's permission rules and whether they can be read and changed here. */
  readonly permissions?: PanelPermissions;
}

/**
 * The origin a browserAuth connector is signed in on, or undefined when what
 * `inspect` printed is not safe to open: not a bare https origin, not one of the
 * connector's declared `browserOrigins`, or on a connector that also has an
 * account (which `browserAuth` forbids).
 */
function readBrowserSignIn(
  value: unknown,
  browserOrigins: readonly string[] | undefined,
  credentialCount: number,
  browserLogin: unknown,
): string | undefined {
  if (typeof value !== "object" || value === null || browserOrigins === undefined) return undefined;
  if (credentialCount > 0 || browserLogin === true) return undefined;
  const { origin } = value as { origin?: unknown };
  if (typeof origin !== "string") return undefined;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.origin !== origin) return undefined;
    return browserOrigins.some((entry) => new URL(entry).origin === origin) ? origin : undefined;
  } catch {
    return undefined;
  }
}

/** The sign-in hosts `inspect` printed for a browserAuth connector: bare https origins only, at most 4. */
function readSignInOrigins(value: unknown): readonly string[] | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { signInOrigins } = value as { signInOrigins?: unknown };
  if (!Array.isArray(signInOrigins)) return undefined;
  const origins: string[] = [];
  for (const entry of signInOrigins.slice(0, MAX_BROWSER_AUTH_HOSTS)) {
    try {
      // A trailing slash is accepted, as core does; anything with a path, query or fragment is not an origin.
      const url = new URL(entry as string);
      if (url.protocol === "https:" && url.pathname === "/" && url.search === "" && url.hash === "" && !origins.includes(url.origin)) origins.push(url.origin);
    } catch {
      // not a URL: dropped
    }
  }
  return origins.length === 0 ? undefined : origins;
}

interface InspectOutput {
  readonly cli?: unknown;
  readonly modules: readonly {
    id: string;
    displayName: string;
    homepage: string;
    sourceKind: string;
    category: string;
    package?: unknown;
    icon?: unknown;
    browserOrigins?: unknown;
    humanCheck?: unknown;
    browserAuth?: unknown;
    description?: unknown;
    descriptions?: unknown;
    version?: unknown;
    install?: unknown;
    previousVersion?: unknown;
    layerOnly?: unknown;
    installRoot?: unknown;
    country?: string;
    verifiedAt?: string;
    oauth?: PanelOAuth;
    interactiveLogin?: unknown;
    browserLogin?: unknown;
    credentials: readonly {
      name: string;
      env: string;
      required: boolean;
      secret: boolean;
      setBy?: unknown;
      kind?: unknown;
      testOnly?: unknown;
    }[];
    tools: readonly {
      name: string;
      readOnly: boolean;
      description: string;
      descriptions?: Readonly<Record<string, string>>;
      thirdPartyData?: readonly string[];
    }[];
  }[];
}

export interface Sources {
  /** The `pontix` executable. Its `inspect` output is the contract we read. */
  readonly cli: string;
  /** The environment file `pontix serve` will be given, read for presence only. */
  readonly envFile: string;
  /** Where a server run publishes what it did. */
  readonly statusFile: string;
  /** Connector artwork, supplied by whoever runs the panel. */
  readonly iconDir: string;
  /**
   * Where the primary account of each module is named (`accounts.json`). Absent:
   * every primary is `default` and nothing can be renamed.
   */
  readonly accountsFile?: string;
  /**
   * Where the outcome of each module's field-name confirmation is kept. Absent:
   * the panel confirms nothing and shows no local confirmation.
   */
  readonly confirmationsFile?: string;
}

/** What the panel needs of the store to list accounts. */
export interface AccountStore {
  fieldsFor(module: string, account?: string): string[];
  accountsFor?(module: string): string[];
}

/**
 * The primary account's name for a module, `principal` until one is chosen.
 *
 * Given the store, an unnamed primary steps aside for a stored account that is
 * already called `principal`, as the server does.
 */
export function primaryNameOf(sources: Pick<Sources, "accountsFile">, id: string, store?: AccountStore): string {
  return primaryAccount(
    sources.accountsFile === undefined ? {} : readAccounts(sources.accountsFile),
    id,
    store?.accountsFor?.(id) ?? [],
  );
}

/**
 * The store slot a name from a request means: undefined for the primary
 * account, which `default` still is unless a stored account really has that name.
 */
export function accountSlotOf(
  sources: Pick<Sources, "accountsFile">,
  store: AccountStore | undefined,
  id: string,
  asked: string | undefined,
): string | undefined {
  const primary = primaryNameOf(sources, id, store);
  return accountSlot(asked, primary, (store?.accountsFor?.(id) ?? []).filter((name) => name !== primary));
}

/**
 * The flags that make a spawned CLI act for one account.
 *
 * The primary gets no `--account`, so its command is exactly the one it always
 * was; a name that is the primary's is the primary. The accounts file travels
 * only when the panel uses a path the CLI would not pick itself.
 */
export function accountArgs(sources: Sources, id: string, account: string | undefined, store?: AccountStore): string[] {
  const args: string[] = [];
  if (sources.accountsFile !== undefined && sources.accountsFile !== (process.env["PONTIX_ACCOUNTS_FILE"] ?? defaultAccountsPath(homedir()))) {
    args.push("--accounts-file", sources.accountsFile);
  }
  const slot = accountSlotOf(sources, store, id, account);
  if (slot !== undefined) args.push("--account", slot);
  return args;
}

/**
 * Lists the installed modules and what each still needs.
 *
 * The panel asks the CLI rather than importing adapters, and that is a security
 * choice before it is a tidiness one: adapters are third-party packages, and the
 * panel is the component exposed to a network. It should never load their code.
 * `pontix inspect` starts nothing and touches no credential.
 */
export async function listModules(
  config: PanelConfig,
  sources: Sources,
  /** Consulted before the environment file, matching what the server does. */
  store?: AccountStore,
): Promise<PanelModule[]> {
  return (await inspectInstall(config, sources, store)).modules;
}

/**
 * Where the CLI itself is installed: where a connector that is not here yet would go.
 *
 * The wire shape is the CLI's `CliInstall` (`installRoot: string | null`, null
 * for a checkout). `readCliInstall` maps it to this union, so that a root exists
 * exactly when the install is npm and nothing downstream has to check both.
 */
export type CliInstall =
  | { readonly install: "npm"; /** The directory whose `node_modules` holds the CLI. */ readonly installRoot: string }
  | { readonly install: "checkout" };

/**
 * The module list plus how the CLI was installed, from one `inspect` run.
 * `cli` is absent when the CLI predates the field: the panel then claims
 * nothing about it and refuses to install.
 */
export async function inspectInstall(
  config: PanelConfig,
  sources: Sources,
  store?: AccountStore,
): Promise<{ modules: PanelModule[]; cli?: CliInstall }> {
  const { stdout } = await run(sources.cli, ["inspect"], { timeout: 15_000 });
  const parsed = JSON.parse(stdout) as InspectOutput;
  const cli = readCliInstall(parsed.cli);
  return { modules: moduleList(parsed, config, sources, store), ...(cli === undefined ? {} : { cli }) };
}

/** Another process's output, so only the known shapes pass. */
export function readCliInstall(value: unknown): CliInstall | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { install, installRoot } = value as { install?: unknown; installRoot?: unknown };
  if (install === "checkout") return { install };
  if (
    install === "npm" &&
    typeof installRoot === "string" &&
    isAbsolute(installRoot) &&
    !installRoot.includes("\0")
  ) {
    return { install, installRoot };
  }
  return undefined;
}

function moduleList(
  parsed: InspectOutput,
  config: PanelConfig,
  sources: Sources,
  store?: AccountStore,
): PanelModule[] {
  const present = readPresentKeys(sources.envFile);
  // What the server's `--allow-writes` opens, so a write it opens is shown as such.
  const activity = readActivity(sources.statusFile);
  const flag = activity.allowWrites;
  const confirmations = sources.confirmationsFile === undefined ? {} : readConfirmations(sources.confirmationsFile);
  const enabled = new Set(config.enabled);
  // Discovery reads values, and the panel only knows which variables are set.
  const presentEnv = Object.fromEntries([...present].map((key) => [key, "set"]));

  return parsed.modules
    .filter((module) => ID.test(module.id))
    .map((module) => {
      // Another process's output: only the one known marker passes through.
      // Test-only fields are dropped here, before anything is derived from the
      // list, so they are never shown and the save endpoint (which accepts only
      // listed names) refuses them.
      const fields = module.credentials
        .filter((field) => field.testOnly !== true)
        .map(({ setBy, kind, testOnly: _testOnly, ...field }) => ({
          ...field,
          ...(setBy === "login" ? { setBy: "login" as const } : {}),
          ...(kind === "serverUrl" ? { kind: "serverUrl" as const } : {}),
        }));
      const spec = { fields: fields.map((field) => ({ ...field, description: "" })) };
      const lister = store?.accountsFor === undefined ? undefined : { accountsFor: (id: string) => store.accountsFor?.(id) ?? [] };
      // Named from what exists (store and environment), as the server does, so
      // the list and the server agree on what the primary is called.
      const primary = primaryAccount(
        sources.accountsFile === undefined ? {} : readAccounts(sources.accountsFile),
        module.id,
        namedAccounts(module.id, spec, presentEnv, lister),
      );
      const accountList = discoverAccounts(
        module.id,
        spec,
        presentEnv,
        lister,
        primary,
      ).map((name): PanelAccount => {
        const isPrimary = name === primary;
        const stored = new Set(store?.fieldsFor(module.id, isPrimary ? undefined : name) ?? []);
        return {
          name,
          primary: isPrimary,
          credentials: fields.map((field) => ({
            ...field,
            // Either source counts as set, and which one is worth saying: a value
            // in the store is changed here, one in the environment is not.
            set: stored.has(field.name) || present.has(isPrimary ? field.env : accountEnvName(field.env, name)),
            ...(stored.has(field.name) ? { storedHere: true } : {}),
          })),
        };
      });
      const credentials = accountList[0]?.credentials ?? [];
      const view = permissionView({
        moduleId: module.id,
        tools: module.tools,
        accounts: accountList,
        raw: config.permissions,
        allowWrites: flag,
        // A server that is running and did not say what its flag opens: unknown,
        // not none. No report at all, or a report of a server that has stopped,
        // is read as it always was: what the file says, else nothing.
        allowWritesUnknown: activity.reported && activity.running !== false && flag === undefined,
        writeBinding: activity.writeBindings?.[module.id],
        allowThirdPartyData: activity.allowThirdPartyData,
        consent: config.thirdPartyConsent,
      });
      const descriptions = readDescriptions(module.descriptions);
      const browserOrigins = readBrowserOrigins(module.browserOrigins);
      // The same rule the runtime enforces, re-applied from what inspect prints
      // (the credential fields and the browserLogin flag), so a declaration that
      // also has an account is dropped here too.
      const humanCheck = readHumanCheck(module.humanCheck, browserOrigins, {
        credentials: { fields: module.credentials },
        ...(module.browserLogin === true ? { browserLogin: true } : {}),
      });
      const browserSignIn = readBrowserSignIn(module.browserAuth, browserOrigins, module.credentials.length, module.browserLogin);
      const browserSignInOrigins = browserSignIn === undefined ? undefined : readSignInOrigins(module.browserAuth);
      return {
        id: module.id,
        displayName: module.displayName,
        homepage: module.homepage,
        sourceKind: module.sourceKind,
        category: module.category,
        // Read defensively: this is another process's output, and what it says
        // here ends up in an install command's text.
        ...(typeof module.package === "string" && OFFICIAL_PACKAGE.test(module.package)
          ? { package: module.package }
          : {}),
        ...(typeof module.description === "string" && module.description.trim() !== ""
          ? { description: module.description.trim().slice(0, 300) }
          : {}),
        ...(descriptions === undefined ? {} : { descriptions }),
        ...(isFetchableIconUrl(module.icon) ? { icon: module.icon } : {}),
        ...(browserOrigins === undefined ? {} : { browserOrigins }),
        ...(humanCheck === undefined ? {} : { humanCheck }),
        ...(browserSignIn === undefined ? {} : { browserSignIn }),
        ...(browserSignInOrigins === undefined ? {} : { browserSignInOrigins }),
        ...(typeof module.version === "string" && VERSION.test(module.version)
          ? { version: module.version }
          : {}),
        ...(module.install === "npm" || module.install === "checkout" || module.install === "layer"
          ? { install: module.install }
          : {}),
        ...(module.install === "layer" && typeof module.previousVersion === "string" && VERSION.test(module.previousVersion)
          ? { previousVersion: module.previousVersion }
          : {}),
        ...(module.install === "layer" && module.layerOnly === true ? { layerOnly: true as const } : {}),
        ...(typeof module.installRoot === "string" && isAbsolute(module.installRoot) && !module.installRoot.includes("\0")
          ? { installRoot: module.installRoot }
          : {}),
        ...(module.country === undefined ? {} : { country: module.country }),
        ...(module.verifiedAt === undefined ? {} : { verifiedAt: module.verifiedAt }),
        ...(confirmations[module.id] === undefined || !needsConfirmation(module)
          ? {}
          : { confirmation: confirmations[module.id] as FieldConfirmation }),
        ...(module.oauth === undefined ? {} : { oauth: module.oauth }),
        ...(module.interactiveLogin === true ? { interactiveLogin: true as const } : {}),
        ...(module.browserLogin === true ? { browserLogin: true as const } : {}),
        enabled: enabled.has(module.id),
        configured: credentials.every((field) => !field.required || field.set),
        credentials,
        accounts: accountList,
        tools: module.tools.map((tool) => {
          const access = view.access.get(tool.name);
          const shown = access === undefined ? tool : { ...tool, access };
          return tool.thirdPartyData === undefined || tool.thirdPartyData.length === 0
            ? shown
            : {
                ...shown,
                ...(activity.allowThirdPartyData === true ? { thirdPartyFlag: true as const } : {}),
                consentKey: bareToolName(module.id, tool.name),
                consent: consentState(config, module.id, bareToolName(module.id, tool.name), tool.thirdPartyData),
              };
        }),
        permissions: view.permissions,
      };
    });
}

/**
 * The names of the variables that have a non-empty value.
 *
 * Names only, never values: the panel reports whether a password is set and
 * nothing more, so a compromised panel leaks the shape of a setup rather than
 * the accounts behind it.
 */
function readPresentKeys(envFile: string): Set<string> {
  const present = new Set<string>();
  if (!existsSync(envFile)) return present;

  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator <= 0) continue;
    if (trimmed.slice(separator + 1).trim() !== "") present.add(trimmed.slice(0, separator).trim());
  }
  return present;
}

/**
 * Logs the connector in, once, and says whether it worked.
 *
 * Asked of the CLI rather than done here, for the same reason the module list
 * is: the panel never imports adapter code, so a broken connector cannot take
 * the panel down with it and the panel never holds a live session.
 *
 * The child inherits this process's environment, which is what carries
 * `PONTIX_SECRET_KEY_FILE` — so the check runs against exactly the credentials
 * `pontix serve` would resolve, not a different set.
 */
export async function checkModule(id: string, sources: Sources, account?: string, store?: AccountStore): Promise<CheckResult> {
  const args = ["check", id, "--env-file", sources.envFile, ...accountArgs(sources, id, account, store)];
  try {
    const { stdout } = await run(sources.cli, args, { timeout: 30_000 });
    return parseCheck(stdout, id);
  } catch (error: unknown) {
    // A failed check exits non-zero and still prints its verdict, so the
    // payload is read before the rejection is believed. Only a check that could
    // not run at all has nothing to say.
    const printed = (error as { stdout?: string }).stdout;
    if (typeof printed === "string" && printed.trim() !== "") return parseCheck(printed, id);
    return {
      module: id,
      ok: false,
      problem: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Confirms a connector's field names against the person's own account.
 *
 * Runs a read-only capture through the CLI, with the same environment file and
 * account flags as a check, and records what it found. Nothing is recorded when
 * the capture proved nothing (it could not run, or every tool came back empty),
 * so a missing answer never reads as a confirmation or as a failure.
 */
export async function confirmFieldNames(
  id: string,
  sources: Sources,
  account?: string,
  store?: AccountStore,
): Promise<FieldConfirmation | undefined> {
  if (sources.confirmationsFile === undefined) return undefined;
  const args = [id, "--env-file", sources.envFile, ...accountArgs(sources, id, account, store)];
  const found = await runCapture(sources.cli, args, account ?? primaryNameOf(sources, id, store));
  if (found === undefined) return undefined;
  try {
    recordConfirmation(sources.confirmationsFile, id, found);
  } catch {
    // The answer is still true for this reply; it just will not outlast it.
  }
  return found;
}

/** What one browser login came to: stored, or why it was not. */
export type LoginResult = { ok: true } | { ok: false; message: string };

/**
 * Runs `pontix login <id>` for a custom-scheme OAuth connector.
 *
 * The CLI opens a browser on this host and stores the captured refresh token.
 * The timeout is login-sized rather than check-sized: the login is interactive
 * (an SMS code may be involved), so it waits for a person, not a server.
 *
 * No `--env-file` (login does not read it) and no `env` option: the child
 * inherits this process's environment, which carries `PONTIX_SECRET_KEY_FILE`,
 * exactly like `checkModule`.
 */
export async function loginModule(id: string, sources: Sources, account?: string, store?: AccountStore): Promise<LoginResult> {
  try {
    await run(sources.cli, ["login", id, ...accountArgs(sources, id, account, store)], { timeout: 300_000 });
    return { ok: true };
  } catch (error: unknown) {
    // The CLI exits non-zero with its failure as the last line it printed. An
    // interactive login may print progress, a browser URL or SMS instructions
    // before failing, so surface only the final line, not the whole transcript.
    // stderr first: when the error went there, stdout's last line is only the
    // progress before it ("The sign-in opens in the sign-in browser…"), which
    // read as the reason it failed.
    const { stdout, stderr } = error as { stdout?: unknown; stderr?: unknown };
    for (const text of [stderr, stdout]) {
      if (typeof text !== "string") continue;
      const last = text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .at(-1);
      if (last !== undefined) return { ok: false, message: last };
    }
    return { ok: false, message: "The sign-in did not complete." };
  }
}

export interface CheckResult {
  readonly module: string;
  readonly ok: boolean;
  readonly code?: string;
  readonly problem?: string;
  /** Whether it failed before sending anything, or on the service's answer. */
  readonly stage?: "credentials" | "login";
}

function parseCheck(stdout: string, id: string): CheckResult {
  try {
    const parsed = JSON.parse(stdout) as CheckResult;
    return {
      module: id,
      ok: parsed.ok === true,
      ...(typeof parsed.code === "string" ? { code: parsed.code } : {}),
      ...(typeof parsed.problem === "string" ? { problem: parsed.problem } : {}),
      ...(parsed.stage === "credentials" || parsed.stage === "login" ? { stage: parsed.stage } : {}),
    };
  } catch {
    return { module: id, ok: false, problem: "The check produced no readable answer." };
  }
}
