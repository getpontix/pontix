import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { LOOPBACK_CALLBACK_PATH, loopbackRedirectUri, plainErrorCode, type LoginCapture } from "@pontix/core";

/**
 * The listening half of a loopback sign-in (RFC 8252 section 7.3): a one-shot
 * HTTP server on 127.0.0.1 that the provider's redirect lands on.
 *
 * It is bound to the IP literal and never to `localhost` or all interfaces, so
 * only this machine can reach it. It answers the first callback that carries
 * the state of the authorization URL it was armed with, a `code` or an `error`,
 * and then there is nothing left to answer. A callback with any other state
 * (another page guessing the port) is turned away and changes nothing.
 */
export interface LoopbackListener {
  /** `http://127.0.0.1:<port>/oauth/callback`, with the port actually bound. */
  readonly redirectUri: string;
  /**
   * Arms the listener with the authorization URL's `state`, then resolves with
   * the redirect's `code` and `state`; rejects on a refusal, a missing code, or
   * the timeout. Call it before the browser is sent to the URL.
   */
  readonly capture: LoginCapture;
  /** Stops listening and drops every connection. Safe to call more than once. */
  close(): Promise<void>;
}

export interface LoopbackOptions {
  /** A port the provider's client has registered; absent, the system picks a free one. */
  readonly port?: number | undefined;
  readonly timeoutMs: number;
}

/** What the browser shows. Static: nothing from the request is ever written into it. */
function page(response: ServerResponse, status: number, title: string, body: string): void {
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>` +
    `<body><h1>${title}</h1><p>${body}</p></body></html>`;
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'",
    connection: "close",
  });
  response.end(html);
}

export async function startLoopbackListener(options: LoopbackOptions): Promise<LoopbackListener> {
  let settle!: { resolve: (value: { code: string; state: string }) => void; reject: (reason: Error) => void };
  const result = new Promise<{ code: string; state: string }>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // The timeout or a callback can land before capture() is awaited.
  result.catch(() => undefined);
  let settled = false;
  // The state of the authorization URL, set by capture(); until then no
  // callback can be the real one.
  let expected: string | undefined;

  let port = 0;
  const handle = (request: IncomingMessage, response: ServerResponse): void => {
    // A page on the web can point a hostname at 127.0.0.1 (DNS rebinding); only
    // the address the redirect names is served.
    // A browser leaves the default port out of Host.
    const host = request.headers.host;
    if (host !== `127.0.0.1:${port}` && !(port === 80 && host === "127.0.0.1")) {
      page(response, 403, "Not available", "This address is not served.");
      return;
    }
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
    if (request.method !== "GET" || url.pathname !== LOOPBACK_CALLBACK_PATH) {
      page(response, 404, "Not found", "Nothing is served here.");
      return;
    }
    if (settled) {
      page(response, 400, "Sign-in already handled", "Start the sign-in again from the terminal.");
      return;
    }

    const refused = url.searchParams.get("error");
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (expected === undefined || state !== expected) {
      page(response, 400, "Not this sign-in", "This answer does not belong to the sign-in in progress.");
      return;
    }
    if (refused !== null) {
      settled = true;
      const reason = plainErrorCode(refused);
      page(response, 400, "Sign-in was not completed", "Nothing was saved. Return to the terminal.");
      settle.reject(
        new Error(`The sign-in was not completed${reason === undefined ? "" : ` (${reason})`}. Nothing was stored.`),
      );
      return;
    }
    if (code === null || code === "") {
      settled = true;
      page(response, 400, "Sign-in was not completed", "The provider sent no authorization code. Nothing was saved.");
      settle.reject(new Error("The provider's redirect carried no authorization code. Nothing was stored."));
      return;
    }
    settled = true;
    page(response, 200, "Sign-in received", "You can close this tab and return to the terminal.");
    settle.resolve({ code, state });
  };

  const server: Server = createServer(handle);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  }).catch((error: NodeJS.ErrnoException) => {
    throw new Error(
      error.code === "EADDRINUSE"
        ? `Port ${options.port} on 127.0.0.1 is already in use. Free it or pick another with --port.`
        : `Could not listen on 127.0.0.1: ${error.message}`,
    );
  });
  port = (server.address() as AddressInfo).port;

  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    settle.reject(
      new Error(`No sign-in came back within ${Math.round(options.timeoutMs / 1000)} seconds. Nothing was stored.`),
    );
  }, options.timeoutMs);

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= new Promise<void>((resolve) => {
      clearTimeout(timer);
      // The page just sent may still be on its way out, so connections that are
      // busy get a moment to finish before they are cut; a stalled one cannot
      // hold the command open.
      const cut = setTimeout(() => server.closeAllConnections(), 250);
      server.close(() => {
        clearTimeout(cut);
        resolve();
      });
      server.closeIdleConnections();
    });
    return closing;
  };

  const capture: LoginCapture = (authorizationUrl) => {
    expected = new URL(authorizationUrl).searchParams.get("state") ?? undefined;
    return result;
  };
  return { redirectUri: loopbackRedirectUri(port), capture, close };
}

/**
 * Opens `url` in the person's browser, best effort. The URL is passed as one
 * argument to the platform's opener, never through a shell, and a failure is
 * swallowed: the URL is printed regardless, which is what a headless
 * machine has to rely on.
 */
export function openInBrowser(url: string): void {
  const [command, args]: [string, string[]] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // Nothing to do: the printed URL is the fallback.
  }
}
