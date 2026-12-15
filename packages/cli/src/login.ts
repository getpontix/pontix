import {
  accountEnvName,
  assertPersistable,
  matchesBrowserLoginResponse,
  normalizeServerUrl,
  performLogin,
  planCredentialWrite,
  readCapturedValue,
  resolveBrowserLogin,
  resolveClientId,
  ServerUrlError,
  type ServerUrlProblem,
  serverUrlField,
  validateBrowserLoginSpec,
  type Adapter,
  type AdapterSession,
  type BrowserLoginSpec,
  type LoginCapture,
  type LoginIO,
  type OAuthSpec,
  type SecretStore,
} from "@pontix/core";
import {
  CDP_URL,
  connectRemoteBrowser,
  launchBrowser,
  loadPlaywright,
  resolveCdpEndpoint,
  type PwBrowser,
  type PwModule,
  type PwPage,
} from "@pontix/mcp-runtime";
import { createJsonLogin, createTerminalLogin, type JsonLogin } from "./login-io.js";
import { openInBrowser, startLoopbackListener } from "./login-loopback.js";
import { loadAdapter as realLoadAdapter } from "./registry.js";

/**
 * `pontix login <module>`: signs in through a browser and stores the refresh
 * token. The browser is Playwright, loaded only here and only when this command
 * runs, and it is deliberately not a declared dependency of any package: serving
 * connectors must never carry a browser.
 */

export interface LoginIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

export interface RunLoginDeps {
  readonly loadAdapter?: (id: string) => Promise<Adapter<AdapterSession>>;
  readonly openStore?: () => SecretStore | undefined;
  /** Replaces the browser; tests inject one. */
  readonly capture?: (redirectUri: string) => Promise<LoginCapture>;
  /**
   * Replaces the browser of a `browserLogin` connector: resolves with the value
   * of the declared response field, or rejects. Tests inject one.
   */
  readonly captureField?: (spec: BrowserLoginSpec, signal: AbortSignal, options?: CaptureOptions) => Promise<string>;
  readonly io?: LoginIo;
  /** Opens the authorization URL of a loopback sign-in; tests inject one so no browser starts. */
  readonly openUrl?: (url: string) => void;
  /** How long a loopback sign-in waits for the redirect. Defaults to five minutes. */
  readonly loopbackTimeoutMs?: number;
  /** Another account of the connector; absent for the primary one. Already resolved by the caller. */
  readonly account?: string;
  /** The environment credentials resolve from; defaults to the process's. */
  readonly env?: NodeJS.ProcessEnv;
  /** Whether a person is at a terminal. Defaults to stdin and stdout both being one. */
  readonly isTty?: boolean;
  /** Replaces the terminal an interactive login talks through; tests inject one. */
  readonly terminal?: (options: { readonly locale: string }) => { readonly io: LoginIO; abort(): void; close(): void };
  /** Replaces the JSON-lines front end of `--io=json`; tests inject one. */
  readonly jsonLogin?: (options: { readonly locale: string }) => JsonLogin;
  /** The language the login speaks. `runLogin` resolves it from `--lang` and the environment. */
  readonly locale?: string;
  /** How a SIGTERM that the adapter ignores ends the process; tests replace it. */
  readonly exit?: (code: number) => void;
  /** How long an ignored SIGTERM waits before forcing the exit. */
  readonly sigtermGraceMs?: number;
}

export { resolveCdpEndpoint };

/** How a browser capture treats a page it cannot open. */
export interface CaptureOptions {
  /** The address is the person's own: a server that cannot be reached ends the wait with a message. */
  readonly selfHosted?: boolean;
}

/** Navigation errors that mean the server cannot be reached, as opposed to an aborted navigation (a redirect). */
const UNREACHABLE = /ERR_(NAME_NOT_RESOLVED|CONNECTION_REFUSED|CONNECTION_TIMED_OUT|TIMED_OUT|CONNECTION_RESET|CONNECTION_CLOSED|EMPTY_RESPONSE|ADDRESS_UNREACHABLE|NETWORK_UNREACHABLE|INTERNET_DISCONNECTED|CERT_|SSL_|TLS_)|NS_ERROR_(UNKNOWN_HOST|CONNECTION_REFUSED|NET_)|SEC_ERROR|SSL_ERROR/;
/** Playwright's own limit on a navigation. It also fires on a page that answered but loads slowly, so it only counts when nothing did. */
const NAVIGATION_TIMEOUT = /Timeout \d+ms exceeded/;

/** Where the person watches that browser; only used to say so. */
const VIEW_URL = "PONTIX_LOGIN_VIEW_URL";

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
/** Exit status of a process ended by SIGINT, by shell convention. */
const EXIT_ABORTED = 130;
const SIGTERM_GRACE_MS = 3000;
const ABORTED = "Login aborted. Nothing was stored.";

/**
 * `--io=json` is the only value `--io` takes. Anything else is refused rather
 * than falling back to the terminal, so a typo cannot start a prompt nobody is
 * there to answer.
 */
function readIoFlag(flags: readonly string[]): { json: boolean } | { error: string } {
  const tokens = flags.filter((flag) => flag === "--io" || flag.startsWith("--io="));
  if (tokens.length === 0) return { json: false };
  if (tokens.length === 1 && tokens[0] === "--io=json") return { json: true };
  return { error: `Unknown --io value. The only one is --io=json.` };
}

/** `--port <n>` (or `--port=<n>`): a TCP port, 1 to 65535; absent when not given. */
function readPortFlag(flags: readonly string[]): { port: number | undefined } | { error: string } {
  const index = flags.findIndex((flag) => flag === "--port" || flag.startsWith("--port="));
  if (index === -1) return { port: undefined };
  const token = flags[index] as string;
  const raw = token === "--port" ? flags[index + 1] : token.slice("--port=".length);
  const port = raw !== undefined && /^[0-9]{1,5}$/.test(raw) ? Number(raw) : Number.NaN;
  return port >= 1 && port <= 65535 ? { port } : { error: "--port expects a port number between 1 and 65535." };
}

/** A short lowercase language code, optionally with a region: `es`, `pt-br`. */
const LANG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/;

/**
 * The language of a login: `--lang`, else what the terminal's locale
 * variables say (`es_ES.UTF-8` is `es`), else English. A bad `--lang` is
 * refused, as a bad `--io` is, rather than guessed at.
 */
function readLocale(flags: readonly string[], env: NodeJS.ProcessEnv): { locale: string } | { error: string } {
  // Both `--lang es` and `--lang=es`, as `--io=json` is spelled with an equals.
  const index = flags.findIndex((flag) => flag === "--lang" || flag.startsWith("--lang="));
  if (index !== -1) {
    const token = flags[index] as string;
    const value = (token === "--lang" ? flags[index + 1] : token.slice("--lang=".length))?.toLowerCase().replace(/_/g, "-");
    return value !== undefined && LANG.test(value)
      ? { locale: value }
      : { error: "--lang expects a language code such as en or es." };
  }
  const fromEnv = /^([a-z]{2,3})(?:[_.@-]|$)/i.exec(env["LC_ALL"] || env["LC_MESSAGES"] || env["LANG"] || "");
  return { locale: fromEnv?.[1] === undefined ? "en" : fromEnv[1].toLowerCase() };
}

/** Returns the process exit code: 0 on success, 1 on any failure. */
export async function runLogin(
  named: readonly string[],
  flags: readonly string[],
  deps: RunLoginDeps = {},
): Promise<number> {
  const writeErr = deps.io?.err ?? ((line: string) => process.stderr.write(`${line}\n`));
  const mode = readIoFlag(flags);
  if ("error" in mode) {
    writeErr(mode.error);
    return 1;
  }
  const lang = readLocale(flags, deps.env ?? process.env);
  if ("error" in lang) {
    writeErr(lang.error);
    return 1;
  }
  const { locale } = lang;
  const portFlag = readPortFlag(flags);
  if ("error" in portFlag) {
    writeErr(portFlag.error);
    return 1;
  }
  const { port } = portFlag;
  if (!mode.json) return runLoginIn(named, { ...deps, locale }, undefined, port);

  const json =
    deps.jsonLogin?.({ locale }) ?? createJsonLogin({ input: process.stdin, output: process.stdout, locale });
  // What the command would print goes out as events, so stdout holds event
  // lines and nothing else. Only the last line is the outcome's message: an
  // earlier one is information and must not end the exchange.
  let last: string | undefined;
  const note = (line: string): void => {
    if (last !== undefined) json.io.say(last);
    last = line;
  };

  // SIGTERM replaces Node's default termination, so the process must still
  // end: abort, and if the adapter ignores the signal, close the exchange and
  // exit after a short grace period rather than hang.
  let grace: NodeJS.Timeout | undefined;
  const onTerm = (): void => {
    json.abort();
    grace = setTimeout(() => {
      json.done(false, ABORTED);
      json.flush(() => (deps.exit ?? process.exit)(EXIT_ABORTED));
    }, deps.sigtermGraceMs ?? SIGTERM_GRACE_MS);
    grace.unref();
  };
  process.once("SIGTERM", onTerm);
  try {
    const code = await runLoginIn(named, { ...deps, locale, io: { out: note, err: note } }, json, port);
    // The one `done`, from the actual outcome.
    json.done(code === 0, last ?? (code === 0 ? "Signed in." : "The login did not complete."));
    return code;
  } finally {
    process.removeListener("SIGTERM", onTerm);
    if (grace !== undefined) clearTimeout(grace);
    json.close();
  }
}

/** `session` is present for `--io=json`: it replaces the terminal and its TTY requirement. */
async function runLoginIn(
  named: readonly string[],
  deps: RunLoginDeps,
  session?: JsonLogin,
  port?: number,
): Promise<number> {
  const io: LoginIo = deps.io ?? {
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
  };

  if (named.length !== 1) {
    io.err("Name exactly one module: pontix login <module>");
    return 1;
  }
  const id = named[0] as string;

  let adapter: Adapter<AdapterSession>;
  try {
    adapter = await (deps.loadAdapter ?? realLoadAdapter)(id);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }

  if (session !== undefined && adapter.interactiveLogin === undefined && adapter.browserLogin === undefined) {
    io.err(`${id} has no interactive login, so --io=json has nothing to drive.`);
    return 1;
  }

  const account = deps.account;
  const forAccount = account === undefined ? "" : ` (account ${account})`;
  if (adapter.interactiveLogin !== undefined) {
    return runInteractiveLogin(adapter, adapter.interactiveLogin.bind(adapter), account, deps, io, session);
  }
  if (adapter.browserLogin !== undefined) {
    const declared = adapter.browserLogin;
    try {
      validateBrowserLoginSpec(declared, adapter.credentials);
    } catch (error) {
      io.err(error instanceof Error ? error.message : String(error));
      return 1;
    }
    // Stored by the same path as any interactive login, so the same checks run:
    // declared field, non-empty value, the environment never shadowed, and all
    // or nothing. The browser step is the only thing that differs.
    return runInteractiveLogin(
      adapter,
      // The terminal confirms the address each time; the panel has just had it
      // saved by the person, so it is only asked for when none is.
      browserSignIn(adapter, declared, deps.captureField ?? browserCaptureField, deps.env ?? process.env, account, session === undefined),
      account,
      deps,
      io,
      session,
    );
  }
  const spec = adapter.oauth;
  if (spec === undefined) {
    io.err(`${id} has no browser login of this kind: it declares no OAuth sign-in.`);
    return 1;
  }
  if (spec.redirectUri !== undefined && port !== undefined) {
    io.err(`--port only applies to a loopback sign-in, and ${id} declares its own redirect.`);
    return 1;
  }

  let store: SecretStore | undefined;
  try {
    store = deps.openStore?.();
  } catch (error) {
    // runLogin reports through its exit code rather than throwing, so a store
    // that refuses to open (a misconfigured key, say) is a message, not a crash.
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
  // The client id and secret are the operator's own (gcal: their Google Cloud
  // project), so they may sit in the store or, like every other credential, in
  // the field's environment variable (an --env-file included). A stored value
  // wins, as it does when the server reads credentials.
  const env = deps.env ?? process.env;
  /** The variable a declared field is read from, for this account. */
  const variableFor = (name: string): string | undefined => {
    const declared = adapter.credentials.fields.find((field) => field.name === name);
    if (declared === undefined) return undefined;
    return account === undefined ? declared.env : accountEnvName(declared.env, account);
  };
  const credential = (name: string): string | undefined => {
    const stored = store?.get(id, name, account);
    if (stored !== undefined && stored !== "") return stored;
    const variable = variableFor(name);
    const fromVariable = variable === undefined ? undefined : env[variable];
    return fromVariable === "" ? undefined : fromVariable;
  };
  const clientId = resolveClientId(spec, credential);
  if (clientId === undefined || clientId === "") {
    const idVariable = spec.clientIdField === undefined ? undefined : variableFor(spec.clientIdField);
    const orVariable = idVariable === undefined ? "" : ` or ${idVariable}`;
    io.err(
      `No client id for ${id}${forAccount}. Set the credential field "${spec.clientIdField ?? "clientId"}"${orVariable} before logging in.`,
    );
    return 1;
  }
  if (store === undefined) {
    io.err("No credential store to write the refresh token to. Create one with the panel, or pass --secrets-file.");
    return 1;
  }

  const clientSecret = spec.clientSecretField === undefined ? undefined : credential(spec.clientSecretField);

  if (spec.redirectUri === undefined) {
    return runLoopbackLogin({ id, spec, clientId, clientSecret, port, store, account, forAccount }, deps, io);
  }

  // Said before the browser step, which waits for the person: with a sidecar
  // the window is somewhere they have to be told to look.
  const remote = remoteBrowserNotice(deps.env ?? process.env, (deps.locale ?? "en").toLowerCase().startsWith("es"));
  if (remote !== undefined) io.out(remote);

  let capture: LoginCapture;
  try {
    capture = await (deps.capture ?? browserCapture)(spec.redirectUri);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }

  try {
    const { refreshToken } = await performLogin({
      spec,
      clientId,
      clientSecret,
      redirectUri: spec.redirectUri,
      capture,
    });
    store.set(id, spec.refreshTokenField, refreshToken, account);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }

  io.out(`Signed in. Stored ${spec.refreshTokenField} for ${id}${forAccount}.`);
  return 0;
}

interface LoopbackLogin {
  readonly id: string;
  readonly spec: OAuthSpec;
  readonly clientId: string;
  readonly clientSecret: string | undefined;
  readonly port: number | undefined;
  readonly store: SecretStore;
  readonly account: string | undefined;
  readonly forAccount: string;
}

/**
 * A sign-in for a connector that declares no redirect of its own: the provider
 * redirects to a one-shot listener on 127.0.0.1 (RFC 8252 section 7.3). The URL
 * is always printed, since a headless machine has no browser to open; opening
 * one is a courtesy. The listener is closed on every path and nothing is stored
 * unless the exchange produced a refresh token.
 */
async function runLoopbackLogin(login: LoopbackLogin, deps: RunLoginDeps, io: LoginIo): Promise<number> {
  const { id, spec, clientId, clientSecret, port, store, account, forAccount } = login;

  let listener: Awaited<ReturnType<typeof startLoopbackListener>>;
  try {
    listener = await startLoopbackListener({ port, timeoutMs: deps.loopbackTimeoutMs ?? LOGIN_TIMEOUT_MS });
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }

  try {
    const { refreshToken } = await performLogin({
      spec,
      clientId,
      clientSecret,
      redirectUri: listener.redirectUri,
      capture: async (url, redirectUri) => {
        io.out(`Open this address in a browser to sign in to ${id}${forAccount}:`);
        io.out(url);
        io.out(`Waiting for the sign-in to come back to ${redirectUri} ...`);
        // Armed with this URL's state before the browser can come back.
        const captured = listener.capture(url, redirectUri);
        (deps.openUrl ?? openInBrowser)(url);
        return await captured;
      },
    });
    store.set(id, spec.refreshTokenField, refreshToken, account);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    await listener.close();
  }

  io.out(`Signed in. Stored ${spec.refreshTokenField} for ${id}${forAccount}.`);
  return 0;
}

/**
 * `pontix login` for a connector that signs in at the terminal.
 *
 * The adapter asks the questions and returns the credential fields to keep;
 * this stores them the way the browser login stores its refresh token (same
 * store, same account slot), after checking every one before writing any.
 */
async function runInteractiveLogin(
  adapter: Adapter<AdapterSession>,
  interactiveLogin: NonNullable<Adapter<AdapterSession>["interactiveLogin"]>,
  account: string | undefined,
  deps: RunLoginDeps,
  io: LoginIo,
  session: JsonLogin | undefined,
): Promise<number> {
  const id = adapter.id;
  const forAccount = account === undefined ? "" : ` (account ${account})`;
  const env = deps.env ?? process.env;

  // A program driving `--io=json` is not a terminal and does not need to be.
  const isTty = deps.isTty ?? (process.stdin.isTTY === true && process.stdout.isTTY === true);
  if (session === undefined && !isTty) {
    io.err(`pontix login ${id} is interactive: run it in a terminal, not with input piped in.`);
    return 1;
  }

  let store: SecretStore | undefined;
  try {
    store = deps.openStore?.();
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
  if (store === undefined) {
    io.err("No credential store to write the credentials to. Create one with the panel, or pass --secrets-file.");
    return 1;
  }

  // What resolves now, the way serving resolves it: the store first, then the
  // environment. Remember which came from the environment, since a stored value
  // would shadow it.
  const current: Record<string, string | undefined> = {};
  const fromEnv = new Map<string, string>();
  // What the store holds now, kept so a failed write can be put back.
  const previous = new Map<string, string | undefined>();
  try {
    for (const field of adapter.credentials.fields) {
      const stored = store.get(id, field.name, account);
      previous.set(field.name, stored);
      const envName = account === undefined ? field.env : accountEnvName(field.env, account);
      const fromVariable = env[envName];
      if (stored !== undefined && stored !== "") current[field.name] = stored;
      else if (fromVariable !== undefined && fromVariable !== "") {
        current[field.name] = fromVariable;
        fromEnv.set(field.name, envName);
      } else current[field.name] = undefined;
    }
  } catch (error) {
    io.err(`Could not read the credential store: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  const locale = deps.locale ?? "en";
  const terminal =
    session ??
    deps.terminal?.({ locale }) ??
    createTerminalLogin({ input: process.stdin, output: process.stdout, terminal: true, locale });
  const onSigint = (): void => terminal.abort();
  process.once("SIGINT", onSigint);

  let returned: Readonly<Record<string, string>>;
  try {
    returned = await interactiveLogin(terminal.io, Object.freeze(current));
  } catch (error) {
    if (terminal.io.signal.aborted) {
      io.err(ABORTED);
      return EXIT_ABORTED;
    }
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    process.removeListener("SIGINT", onSigint);
    terminal.close();
  }
  if (terminal.io.signal.aborted) {
    io.err(ABORTED);
    return EXIT_ABORTED;
  }

  if (typeof returned !== "object" || returned === null || Array.isArray(returned)) {
    io.err(`The ${id} login returned something other than a set of credential fields. Nothing was stored.`);
    return 1;
  }
  const entries = Object.entries(returned);
  if (entries.length === 0) {
    io.err(`The ${id} login returned no credentials. Nothing was stored.`);
    return 1;
  }
  // All of them are checked before the first is written, so a refusal leaves
  // the store as it was. A field the environment already supplies with the same
  // value is left there, not copied into the store: the login only handed back
  // what it was given.
  const toWrite: [string, string][] = [];
  try {
    for (const [field, value] of entries) {
      assertPersistable(id, adapter.credentials, field, value);
      const envName = fromEnv.get(field);
      // The address is always recorded, even when the environment supplied it:
      // the token is only good for the server it came from, and the store must
      // say which, so a change of address can drop what belonged to the other.
      if (envName === undefined || field === serverUrlField(adapter.credentials)?.name) {
        toWrite.push([field, value]);
        continue;
      }
      if (sameValue(adapter, field, current[field], value)) continue;
      io.err(
        `${field} is set by ${envName} to a different value than this login produced. Unset ${envName} and run pontix login ${id} again. Nothing was stored.`,
      );
      return 1;
    }
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }

  // A connector with a server URL is written in one locked step that also drops
  // what belonged to a previous address: its token must not be sent to the new
  // one. A single write is all or nothing by itself.
  const dropped: string[] = [];
  const urlName = serverUrlField(adapter.credentials)?.name;
  if (urlName !== undefined && toWrite.length > 0) {
    try {
      store.update(id, account, (read) => {
        // A sign-in can last minutes. If the saved address changed meanwhile
        // (saved in the panel, say), this login belongs to the old one and must
        // not overwrite the newer save or its secrets.
        if (read(urlName) !== previous.get(urlName)) throw new StaleLogin();
        const plan = planCredentialWrite(adapter.credentials, Object.fromEntries(toWrite), read);
        for (const field of plan.forget) if (read(field) !== undefined) dropped.push(field);
        return plan;
      });
    } catch (error) {
      io.err(
        error instanceof StaleLogin
          ? `The saved server address changed while you were signing in. Nothing was stored: run pontix login ${id} again.`
          : `Could not store the credentials: ${error instanceof Error ? error.message : String(error)}. Nothing was changed.`,
      );
      return 1;
    }
    const kept = entries.filter(([field]) => !toWrite.some(([written]) => written === field));
    io.out(
      `Signed in. Stored ${toWrite.map(([field]) => field).join(", ")} for ${id}${forAccount}.` +
        (dropped.length === 0 ? "" : ` Discarded ${dropped.join(", ")}, saved for the previous server.`) +
        (kept.length === 0 ? "" : ` Left ${kept.map(([field]) => field).join(", ")} in the environment.`),
    );
    return 0;
  }

  // All or nothing: a write that fails part-way puts back the fields already
  // written, so the store never holds half of a login (a new session beside the
  // api id of another account, say).
  const written: string[] = [];
  try {
    for (const [field, value] of toWrite) {
      store.set(id, field, value, account);
      written.push(field);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const unrestored: string[] = [];
    for (const field of written) {
      try {
        const before = previous.get(field);
        if (before === undefined) store.forget(id, field, account);
        else store.set(id, field, before, account);
      } catch {
        unrestored.push(field);
      }
    }
    io.err(
      unrestored.length === 0
        ? `Could not store the credentials: ${reason}. Nothing was changed.`
        : `Could not store the credentials: ${reason}. Could not restore ${unrestored.join(", ")}; run pontix login ${id} again.`,
    );
    return 1;
  }

  const kept = entries.filter(([field]) => !toWrite.some(([written]) => written === field));
  const stored = toWrite.length === 0 ? "Stored nothing new" : `Stored ${toWrite.map(([field]) => field).join(", ")}`;
  io.out(
    `Signed in. ${stored} for ${id}${forAccount}.` +
      (kept.length === 0 ? "" : ` Left ${kept.map(([field]) => field).join(", ")} in the environment.`),
  );
  return 0;
}

/** The saved server address is not the one this login started from. */
class StaleLogin extends Error {}

/** Whether a value a login produced is the one already supplied; a server URL is compared as normalised. */
function sameValue(adapter: Adapter<AdapterSession>, field: string, supplied: string | undefined, produced: string): boolean {
  if (supplied === produced) return true;
  if (supplied === undefined || serverUrlField(adapter.credentials)?.name !== field) return false;
  try {
    return normalizeServerUrl(supplied) === produced;
  } catch {
    return false;
  }
}

/**
 * The interactive step of a connector that signs in on its own website: settle
 * the server address first when the connector has one, say what is about to
 * happen, wait for the one declared response, and hand back what it captured.
 * What it returns is never printed.
 *
 * The address comes back with the captured value, so the two are stored in one
 * step: a sign-in that fails leaves the old address and the old token as they
 * were, never a new address beside a token that belongs to another server.
 */
function browserSignIn(
  adapter: Adapter<AdapterSession>,
  declared: BrowserLoginSpec,
  captureField: (spec: BrowserLoginSpec, signal: AbortSignal, options?: CaptureOptions) => Promise<string>,
  env: NodeJS.ProcessEnv,
  account: string | undefined,
  confirmAddress: boolean,
): NonNullable<Adapter<AdapterSession>["interactiveLogin"]> {
  return async (io, current) => {
    const es = io.locale.toLowerCase().startsWith("es");
    const urlField = serverUrlField(adapter.credentials);
    let serverUrl: string | undefined;
    if (urlField !== undefined) {
      const variable = account === undefined ? urlField.env : accountEnvName(urlField.env, account);
      const fixed = (env[variable] ?? "") !== "" && current[urlField.name] === env[variable];
      serverUrl = await settleServerUrl(io, current[urlField.name], fixed ? variable : undefined, confirmAddress, es);
    }
    const spec = resolveBrowserLogin(declared, adapter.credentials, serverUrl);
    const host = new URL(spec.startUrl).host;
    // With a sidecar the window is not on this machine, so "a window will open"
    // would send the person looking in the wrong place. The panel shows the
    // view address as a link; a terminal user gets it from this line.
    const view = remoteBrowserNotice(env, es);
    io.say(
      view !== undefined
        ? view
        : es
          ? `Se abrirá una ventana del navegador en ${host}. Inicia sesión allí; la ventana se cerrará sola cuando termines.`
          : `A browser window will open on ${host}. Sign in there; the window closes by itself when you are done.`,
    );
    // Only an address the person typed can be wrong: a connector's own fixed
    // address keeps the behaviour it always had.
    const captured =
      urlField === undefined ? await captureField(spec, io.signal) : await captureField(spec, io.signal, { selfHosted: true });
    return {
      [spec.capture.into]: captured,
      ...(urlField === undefined || serverUrl === undefined ? {} : { [urlField.name]: serverUrl }),
    };
  };
}

const SERVER_URL_ES: Record<ServerUrlProblem, string> = {
  empty: "La dirección del servidor está vacía. Escribe la de tu servidor, por ejemplo https://ci.ejemplo.com.",
  not_url: "La dirección del servidor no es una dirección. Escríbela completa, por ejemplo https://ci.ejemplo.com.",
  not_https: "La dirección del servidor debe empezar por https://. No se admite http sin cifrar.",
  userinfo: "La dirección del servidor no puede incluir usuario ni contraseña.",
  query: "La dirección del servidor no puede incluir parámetros (?...).",
  fragment: "La dirección del servidor no puede incluir un fragmento (#...).",
  bad_path:
    "La ruta de la dirección del servidor no está permitida: sin segmentos vacíos, ni . ni .., ni barras invertidas, barras codificadas o puntos codificados.",
  too_long: "La dirección del servidor es demasiado larga.",
};

/** How many times a mistyped address is asked for again before the login gives up. */
const ADDRESS_ATTEMPTS = 3;

/**
 * The normalised server address to sign in against.
 *
 * One set by an environment variable is used as it is, and cannot be changed
 * here. Otherwise the saved one is used without a question when the caller said
 * it was confirmed already (the panel), and asked about when it was not (a
 * terminal): Enter keeps it, anything else replaces it. The address is checked
 * by core before anything opens, and a wrong one is asked for again.
 */
async function settleServerUrl(
  io: LoginIO,
  saved: string | undefined,
  pinnedBy: string | undefined,
  confirm: boolean,
  es: boolean,
): Promise<string> {
  // Said by the stable code core gives, in the language the prompt speaks.
  const reject = (error: unknown): Error =>
    new Error(
      error instanceof ServerUrlError
        ? es
          ? SERVER_URL_ES[error.code]
          : error.message
        : es
          ? "La dirección del servidor no es válida."
          : "The server URL is not valid.",
    );
  if (saved !== undefined && (pinnedBy !== undefined || !confirm)) {
    try {
      return normalizeServerUrl(saved);
    } catch (error) {
      const why = reject(error).message;
      throw new Error(
        pinnedBy !== undefined
          ? `${why} ${es ? `Corrige ${pinnedBy}.` : `Fix ${pinnedBy}.`}`
          : `${why} ${es ? "Guarda una dirección nueva y vuelve a intentarlo." : "Save a new address and try again."}`,
      );
    }
  }
  let keep: string | undefined;
  try {
    keep = saved === undefined ? undefined : normalizeServerUrl(saved);
  } catch {
    keep = undefined;
  }
  for (let attempt = 0; attempt < ADDRESS_ATTEMPTS; attempt += 1) {
    const prompt = es
      ? `Dirección del servidor, por ejemplo https://ci.ejemplo.com${keep === undefined ? "" : ` (Intro para mantener ${keep})`}: `
      : `Server address, for example https://ci.example.com${keep === undefined ? "" : ` (press Enter to keep ${keep})`}: `;
    const answer = (await io.ask(prompt)).trim();
    if (io.signal.aborted) throw new Error("Login aborted.");
    if (answer === "" && keep !== undefined) return keep;
    try {
      return normalizeServerUrl(answer);
    } catch (error) {
      io.say(reject(error).message);
    }
  }
  throw new Error(es ? "No se dio una dirección de servidor válida. No se guardó nada." : "No valid server address was given. Nothing was stored.");
}

/**
 * What the remote browser's own window shows once a sign-in is over. Its tab
 * cannot be closed (it is the browser the viewer shows), and a blank one left
 * people unsure whether anything had happened.
 */
const SIGN_IN_OVER_PAGE =
  "data:text/html;charset=utf-8," +
  encodeURIComponent(
    '<!doctype html><title>Pontix</title><body style="font:16px system-ui;margin:3rem;max-width:36rem">' +
      "<h1>The sign-in window is closed</h1>" +
      "<p>Go back to the Pontix panel to see whether it worked. You can leave this tab open.</p></body>",
  );
/** A page to sign in on, and how to put away exactly what was opened for it. */
interface LoginPage {
  readonly page: PwPage;
  close(): Promise<void>;
}

/** The sentence that tells a person where the remote sign-in browser is, or nothing when none is configured. */
function remoteBrowserNotice(env: NodeJS.ProcessEnv, es: boolean): string | undefined {
  if ((env[CDP_URL] ?? "").trim() === "") return undefined;
  const view = (env[VIEW_URL] ?? "").trim();
  if (es) {
    return view === ""
      ? "El inicio de sesión se abre en el navegador de inicio de sesión. Complétalo allí; la ventana se cerrará sola cuando termines."
      : `El inicio de sesión se abre en el navegador de inicio de sesión: ábrelo en ${view} y complétalo allí. La ventana se cerrará sola cuando termines.`;
  }
  return view === ""
    ? "The sign-in opens in the sign-in browser. Complete it there; the window closes by itself when you are done."
    : `The sign-in opens in the sign-in browser: open it at ${view} and complete it there. The window closes by itself when you are done.`;
}

/** Real capture: a headed browser, built lazily so tests and `serve` never load it. */
async function browserCapture(_redirectUri: string): Promise<LoginCapture> {
  const pw = await loadPlaywright();
  return (url, redirectUri) => captureWithBrowser(pw, url, redirectUri);
}

/** A redirect to the connector's URI either carries a code+state, or an OAuth error, or is not one we want. */
export type Redirect = { kind: "code"; code: string; state: string } | { kind: "error"; error: string } | undefined;

/**
 * Classifies the provider's redirect URL.
 *
 * An `error` parameter (the person denied consent, the request was invalid) is
 * read first, so that denial ends the wait with a message instead of hanging
 * until the timeout. A plain `code` + `state` is the success.
 */
export function parseRedirect(raw: string): Redirect {
  let params: URLSearchParams;
  try {
    params = new URL(raw).searchParams;
  } catch {
    return undefined;
  }
  const error = params.get("error");
  if (error !== null) return { kind: "error", error };
  const code = params.get("code");
  const state = params.get("state");
  return code === null || state === null ? undefined : { kind: "code", code, state };
}

/**
 * Does this URL land on the connector's redirect, at a boundary?
 *
 * A bare `startsWith` would also accept `com.app://callback.evil?code=…`, a
 * different endpoint that merely shares a prefix. The code must arrive at the
 * declared URI itself, so the next character is a query, a fragment, a path, or
 * the end.
 */
export function matchesRedirect(url: string, redirectUri: string): boolean {
  if (!url.startsWith(redirectUri)) return false;
  const rest = url.slice(redirectUri.length);
  return rest === "" || rest[0] === "?" || rest[0] === "#" || rest[0] === "/";
}

/**
 * Opens a page to sign in on: in a browser started here, or, when
 * `PONTIX_LOGIN_CDP_URL` is set, in one that is already running.
 *
 * The remote browser is somebody else's process and outlives this login, so it
 * is never closed. What is opened in it is a fresh context (no cookies, no
 * storage, shared with nothing), and closing that context discards everything
 * the sign-in left behind; disconnecting then only ends our connection.
 */
async function openLoginPage(pw: PwModule, env: NodeJS.ProcessEnv = process.env): Promise<LoginPage> {
  const configured = (env[CDP_URL] ?? "").trim();
  if (configured === "") {
    const browser = await launchBrowser(pw);
    try {
      return { page: await browser.newPage(), close: () => browser.close().catch(() => undefined) };
    } catch (error) {
      await browser.close().catch(() => undefined);
      throw error;
    }
  }

  const browser = await connectRemoteBrowser(pw, configured);
  try {
    // `viewport: null` so the page takes the window's real size. Playwright
    // otherwise pins every page at 1280x720, and in a viewer window smaller
    // than that the sign-in form is drawn off the right edge.
    const context = await browser.newContext({ viewport: null });
    return {
      page: await context.newPage(),
      close: async () => {
        await context.close().catch(() => undefined);
        for (const page of browser.contexts?.()[0]?.pages() ?? []) {
          await page.goto(SIGN_IN_OVER_PAGE).catch(() => undefined);
        }
        await browser.close().catch(() => undefined);
      },
    };
  } catch (error) {
    await browser.close().catch(() => undefined);
    throw error;
  }
}

export async function captureWithBrowser(
  pw: PwModule,
  authorizationUrl: string,
  redirectUri: string,
): Promise<{ code: string; state: string }> {
  const { page, close } = await openLoginPage(pw);

  try {
    const captured = new Promise<{ code: string; state: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for the sign-in.")), LOGIN_TIMEOUT_MS);
      const finish = (raw: string): void => {
        if (!matchesRedirect(raw, redirectUri)) return;
        const parsed = parseRedirect(raw);
        if (parsed === undefined) return;
        clearTimeout(timer);
        if (parsed.kind === "error") {
          reject(new Error(`The sign-in was not completed: the provider returned "${parsed.error}".`));
          return;
        }
        resolve({ code: parsed.code, state: parsed.state });
      };
      // The provider answers with `302 Location: <custom scheme>`; read it off
      // the response before Chromium tries to follow it.
      page.on("response", (response) => {
        const location = response.headers()["location"];
        if (location !== undefined) finish(location);
      });
      // Chromium may instead turn the custom-scheme navigation into a failed request.
      page.on("requestfailed", (request) => finish(request.url()));
      page.on("close", () => {
        clearTimeout(timer);
        reject(new Error("The browser window was closed before the sign-in finished."));
      });
    });
    // A navigation that ends in the custom scheme rejects goto; the listeners
    // above are what carry the answer.
    void page.goto(authorizationUrl).catch(() => undefined);
    return await captured;
  } finally {
    await close();
  }
}

/** Real capture for a `browserLogin` connector: Playwright, built lazily like the OAuth one. */
async function browserCaptureField(spec: BrowserLoginSpec, signal: AbortSignal, options?: CaptureOptions): Promise<string> {
  const pw = await loadPlaywright();
  return captureFieldWithBrowser(pw, spec, signal, options);
}

/**
 * Opens a visible browser on the declared start page and resolves with the one
 * declared field of the one declared response.
 *
 * It only listens during the sign-in: it never clicks, types or runs script in the page, reads no
 * request body, cookie or local storage, and reads a response only when
 * `matchesBrowserLoginResponse` says it is the one declared. A wrong password
 * answers 4xx and is not matched, so the wait goes on and the person tries
 * again. A match without the field fails at once, since the service changed.
 * The value is returned to the caller and goes nowhere else: it is in no
 * message, log line or error here.
 */
export async function captureFieldWithBrowser(
  pw: PwModule,
  spec: BrowserLoginSpec,
  signal: AbortSignal,
  options: CaptureOptions = {},
): Promise<string> {
  if (signal.aborted) throw new Error("Login aborted.");
  // Only a resolved declaration has an address to open.
  if (typeof spec.startUrl !== "string") throw new Error("The sign-in address was not resolved.");
  const startUrl = spec.startUrl;
  const { page, close } = await openLoginPage(pw);

  try {
    const captured = new Promise<string>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => finish(new Error("Timed out waiting for the sign-in.")), LOGIN_TIMEOUT_MS);
      const finish = (outcome: string | Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        if (typeof outcome === "string") resolve(outcome);
        else reject(outcome);
      };
      const onAbort = (): void => finish(new Error("Login aborted."));
      signal.addEventListener("abort", onAbort, { once: true });

      let answered = false;
      page.on("response", (response) => {
        answered = true;
        // Method, URL and status are cheap and say whether this is the one; the
        // body is read only after that.
        if (settled) return;
        let hit: boolean;
        try {
          hit = matchesBrowserLoginResponse(spec, {
            method: response.request().method(),
            url: response.url(),
            status: response.status(),
          });
        } catch {
          return;
        }
        if (!hit) return;
        void response
          .text()
          .then((body) => {
            // The content type is only looked at for a text capture; the value
            // is never in a message, so a refusal cannot leak what it refused.
            const contentType = spec.capture.body === "text" ? response.headers()["content-type"] : undefined;
            const captured = readCapturedValue(spec, { body, contentType });
            finish(captured.ok ? captured.value : new Error(captured.message));
          })
          .catch(() => {
            // A body that cannot be read (a redirect, a closed page) is not the
            // answer; the wait goes on.
          });
      });
      page.on("close", () => finish(new Error("The browser window was closed before the sign-in finished.")));
      let loaded = false;
      page.on("load", () => {
        loaded = true;
      });
      void page.goto(startUrl).catch((error: unknown) => {
        // Swallowed for a fixed address, as it always was. For one the person
        // typed, a server that cannot be reached would otherwise leave the wait
        // running to the timeout with nothing said. An aborted navigation (a
        // redirect) and anything after the first page are not that. The address
        // is not in the message.
        if (options.selfHosted !== true || loaded) return;
        const reason = String((error as Error | undefined)?.message ?? "");
        if (!UNREACHABLE.test(reason) && (answered || !NAVIGATION_TIMEOUT.test(reason))) return;
        finish(new Error("Could not reach the server. Check the address, that the server is running, and its certificate. Nothing was stored."));
      });
    });
    return await captured;
  } finally {
    await close();
  }
}
