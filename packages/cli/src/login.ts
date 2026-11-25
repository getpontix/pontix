import {
  accountEnvName,
  assertPersistable,
  performLogin,
  resolveClientId,
  type Adapter,
  type AdapterSession,
  type LoginCapture,
  type LoginIO,
  type SecretStore,
} from "@pontix/core";
import { createJsonLogin, createTerminalLogin, type JsonLogin } from "./login-io.js";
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
  readonly io?: LoginIo;
  /** Another account of the connector; absent for the primary one. Already resolved by the caller. */
  readonly account?: string;
  /** The environment credentials resolve from; defaults to the process's. */
  readonly env?: NodeJS.ProcessEnv;
  /** Whether a person is at a terminal. Defaults to stdin and stdout both being one. */
  readonly isTty?: boolean;
  /** Replaces the terminal an interactive login talks through; tests inject one. */
  readonly terminal?: () => { readonly io: LoginIO; abort(): void; close(): void };
  /** Replaces the JSON-lines front end of `--io=json`; tests inject one. */
  readonly jsonLogin?: () => JsonLogin;
}

const INSTALL_HINT =
  "The browser login needs Playwright, which pontix does not install. Install it where pontix can find it " +
  "(for example: npm install -g playwright-core) and have Google Chrome available, or set PONTIX_LOGIN_BROWSER " +
  "to the path of a Chromium or Chrome executable.";

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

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

/** Returns the process exit code: 0 on success, 1 on any failure. */
export async function runLogin(
  named: readonly string[],
  flags: readonly string[],
  deps: RunLoginDeps = {},
): Promise<number> {
  const mode = readIoFlag(flags);
  if ("error" in mode) {
    (deps.io?.err ?? ((line: string) => process.stderr.write(`${line}\n`)))(mode.error);
    return 1;
  }
  if (!mode.json) return runLoginIn(named, deps, false);

  // Everything this command would print becomes the closing event, so stdout
  // holds event lines and nothing else.
  const json = deps.jsonLogin?.() ?? createJsonLogin({ input: process.stdin, output: process.stdout });
  const onTerm = (): void => json.abort();
  process.once("SIGTERM", onTerm);
  try {
    return await runLoginIn(
      named,
      {
        ...deps,
        io: { out: (line) => json.done(true, line), err: (line) => json.done(false, line) },
        isTty: true,
        terminal: () => json,
      },
      true,
    );
  } finally {
    process.removeListener("SIGTERM", onTerm);
    json.close();
  }
}

async function runLoginIn(named: readonly string[], deps: RunLoginDeps, json: boolean): Promise<number> {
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

  if (json && adapter.interactiveLogin === undefined) {
    io.err(`${id} has no interactive login, so --io=json has nothing to drive.`);
    return 1;
  }

  const account = deps.account;
  const forAccount = account === undefined ? "" : ` (account ${account})`;
  if (adapter.interactiveLogin !== undefined) {
    return runInteractiveLogin(adapter, adapter.interactiveLogin.bind(adapter), account, deps, io);
  }
  const spec = adapter.oauth;
  if (spec === undefined || spec.redirectUri === undefined) {
    io.err(`${id} has no browser login of this kind: it declares no custom-scheme redirect to capture.`);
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
  const clientId = resolveClientId(spec, (field) => store?.get(id, field, account));
  if (clientId === undefined || clientId === "") {
    io.err(
      `No client id for ${id}${forAccount}. Set the credential field "${spec.clientIdField ?? "clientId"}" for ${id}${forAccount} before logging in.`,
    );
    return 1;
  }
  if (store === undefined) {
    io.err("No credential store to write the refresh token to. Create one with the panel, or pass --secrets-file.");
    return 1;
  }

  let capture: LoginCapture;
  try {
    capture = await (deps.capture ?? browserCapture)(spec.redirectUri);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }

  const clientSecret = spec.clientSecretField === undefined ? undefined : store.get(id, spec.clientSecretField, account);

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

/** Exit status of a process ended by SIGINT, by shell convention. */
const EXIT_ABORTED = 130;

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
): Promise<number> {
  const id = adapter.id;
  const forAccount = account === undefined ? "" : ` (account ${account})`;
  const env = deps.env ?? process.env;

  const isTty = deps.isTty ?? (process.stdin.isTTY === true && process.stdout.isTTY === true);
  if (!isTty) {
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

  const terminal =
    deps.terminal?.() ?? createTerminalLogin({ input: process.stdin, output: process.stdout, terminal: true });
  const onSigint = (): void => terminal.abort();
  process.once("SIGINT", onSigint);

  let returned: Readonly<Record<string, string>>;
  try {
    returned = await interactiveLogin(terminal.io, Object.freeze(current));
  } catch (error) {
    if (terminal.io.signal.aborted) {
      io.err("Login aborted. Nothing was stored.");
      return EXIT_ABORTED;
    }
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    process.removeListener("SIGINT", onSigint);
    terminal.close();
  }
  if (terminal.io.signal.aborted) {
    io.err("Login aborted. Nothing was stored.");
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
      if (envName === undefined) {
        toWrite.push([field, value]);
        continue;
      }
      if (current[field] === value) continue;
      io.err(
        `${field} is set by ${envName} to a different value than this login produced. Unset ${envName} and run pontix login ${id} again. Nothing was stored.`,
      );
      return 1;
    }
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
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

/** Minimal shapes of what is used from Playwright, so no type package is needed. */
interface PwRequest {
  url(): string;
}
interface PwResponse {
  headers(): Record<string, string>;
}
interface PwPage {
  on(event: "response", handler: (response: PwResponse) => void): void;
  on(event: "requestfailed" | "request", handler: (request: PwRequest) => void): void;
  on(event: "close", handler: () => void): void;
  goto(url: string): Promise<unknown>;
}
interface PwBrowser {
  newPage(): Promise<PwPage>;
  close(): Promise<void>;
}
interface PwModule {
  chromium: { launch(options: Record<string, unknown>): Promise<PwBrowser> };
}

/** Loads Playwright if it is there. Non-literal specifier: nothing resolves or installs it. */
async function loadPlaywright(): Promise<PwModule> {
  const specifier = "playwright-core";
  const mod = (await import(specifier).catch(() => undefined)) as PwModule | undefined;
  if (mod === undefined || mod.chromium === undefined) throw new Error(INSTALL_HINT);
  return mod;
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

export async function captureWithBrowser(
  pw: PwModule,
  authorizationUrl: string,
  redirectUri: string,
): Promise<{ code: string; state: string }> {
  const executable = process.env["PONTIX_LOGIN_BROWSER"];
  const browser = await pw.chromium
    .launch(
      executable === undefined || executable === ""
        ? { headless: false, channel: "chrome" }
        : { headless: false, executablePath: executable },
    )
    .catch((error: unknown) => {
      // Playwright is installed (we loaded it); the browser itself would not
      // start. That is a different problem from a missing library, so the real
      // cause is kept rather than replaced with the install hint.
      const cause = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Could not start a browser. Install Google Chrome, or set PONTIX_LOGIN_BROWSER to a Chromium or ` +
          `Chrome executable. (${cause})`,
      );
    });

  try {
    const page = await browser.newPage();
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
    await browser.close().catch(() => undefined);
  }
}
