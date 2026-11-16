import {
  performLogin,
  type Adapter,
  type AdapterSession,
  type LoginCapture,
  type SecretStore,
} from "@pontix/core";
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

export interface LoginDeps {
  readonly loadAdapter?: (id: string) => Promise<Adapter<AdapterSession>>;
  readonly openStore?: () => SecretStore | undefined;
  /** Replaces the browser; tests inject one. */
  readonly capture?: (redirectUri: string) => Promise<LoginCapture>;
  readonly io?: LoginIo;
}

const INSTALL_HINT =
  "The browser login needs Playwright, which pontix does not install. Install it where pontix can find it " +
  "(for example: npm install -g playwright-core) and have Google Chrome available, or set PONTIX_LOGIN_BROWSER " +
  "to the path of a Chromium or Chrome executable.";

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

/** Returns the process exit code: 0 on success, 1 on any failure. */
export async function runLogin(
  named: readonly string[],
  _flags: readonly string[],
  deps: LoginDeps = {},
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

  const spec = adapter.oauth;
  if (spec === undefined || spec.redirectUri === undefined) {
    io.err(`${id} has no browser login of this kind: it declares no custom-scheme redirect to capture.`);
    return 1;
  }

  const store = deps.openStore?.();
  const clientId = spec.clientId ?? (spec.clientIdField === undefined ? undefined : store?.get(id, spec.clientIdField));
  if (clientId === undefined || clientId === "") {
    io.err(
      `No client id for ${id}. Set the credential field "${spec.clientIdField ?? "clientId"}" for ${id} before logging in.`,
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

  try {
    const { refreshToken } = await performLogin({
      spec,
      clientId,
      redirectUri: spec.redirectUri,
      capture,
    });
    store.set(id, spec.refreshTokenField, refreshToken);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }

  io.out(`Signed in. Stored ${spec.refreshTokenField} for ${id}.`);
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

/** Parses `code` and `state` from the provider's redirect URL. */
export function parseRedirect(raw: string): { code: string; state: string } | undefined {
  let params: URLSearchParams;
  try {
    params = new URL(raw).searchParams;
  } catch {
    return undefined;
  }
  const code = params.get("code");
  const state = params.get("state");
  return code === null || state === null ? undefined : { code, state };
}

async function captureWithBrowser(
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
    .catch(() => {
      throw new Error(INSTALL_HINT);
    });

  try {
    const page = await browser.newPage();
    const captured = new Promise<{ code: string; state: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for the sign-in.")), LOGIN_TIMEOUT_MS);
      const finish = (raw: string): void => {
        const parsed = parseRedirect(raw);
        if (parsed === undefined) return;
        clearTimeout(timer);
        resolve(parsed);
      };
      // The provider answers with `302 Location: <custom scheme>`; read it off
      // the response before Chromium tries to follow it.
      page.on("response", (response) => {
        const location = response.headers()["location"];
        if (location !== undefined && location.startsWith(redirectUri)) finish(location);
      });
      // Chromium may instead turn the custom-scheme navigation into a failed request.
      page.on("requestfailed", (request) => {
        if (request.url().startsWith(redirectUri)) finish(request.url());
      });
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
