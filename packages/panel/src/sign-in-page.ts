/**
 * Opens a connector's own sign-in site in the Pontix browser, for the owner.
 *
 * A connector that reads the owner's session from the browser (`browserAuth`)
 * finds none until the owner has signed in there. This only navigates: it
 * brings the site's page to the front, or opens one, and never types, clicks or
 * solves anything. The sign-in, CAPTCHA included, is the owner's hand.
 */

/** Opens `origin` in the browser behind `cdpUrl`; a page on one of `signInOrigins` counts as that page. Injected by tests; the default drives the real browser over CDP. */
export type SignInPageOpener = (origin: string, cdpUrl: string, signInOrigins?: readonly string[]) => Promise<void>;

/** What the opener uses of a page, a context and a browser: a fraction of Playwright's. */
export interface SignInPage {
  url(): string;
  goto(url: string, options?: { waitUntil?: "domcontentloaded" }): Promise<unknown>;
  bringToFront(): Promise<unknown>;
  isClosed(): boolean;
}
export interface SignInContext {
  newPage(): Promise<SignInPage>;
  pages(): SignInPage[];
}
export interface SignInBrowser {
  contexts(): SignInContext[];
  /** On a browser reached over CDP this only disconnects: the browser is somebody else's process. */
  close(): Promise<void>;
}

/** How long opening the page may take: a browser that stopped answering must not hold the request. */
const OPEN_TIMEOUT_MS = 15_000;

async function connectOverCdp(cdpUrl: string): Promise<SignInBrowser> {
  const { loadPlaywright, connectRemoteBrowser } = await import("@pontix/mcp-runtime");
  const pw = await loadPlaywright();
  return (await connectRemoteBrowser(pw, cdpUrl)) as unknown as SignInBrowser;
}

const originOf = (url: string): string | undefined => {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};

/**
 * The real opener. A page already on `origin` is focused as it is: the owner
 * may be halfway through the form, and loading it again would lose that. The
 * same goes for a page on one of the connector's `signInOrigins`. Only
 * when there is none is a page opened, in the browser's default context (the
 * window the viewer shows).
 */
export function openSignInPage(connect: (cdpUrl: string) => Promise<SignInBrowser> = connectOverCdp): SignInPageOpener {
  return async (origin, cdpUrl, signInOrigins = []) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("The browser did not answer in time.")), OPEN_TIMEOUT_MS);
    });
    deadline.catch(() => undefined);
    const connecting = Promise.resolve().then(() => connect(cdpUrl));
    let browser: SignInBrowser | undefined;
    try {
      browser = await Promise.race([connecting, deadline]);
      const context = browser.contexts()[0];
      if (context === undefined) throw new Error("The browser has no default window to open the page in.");
      // A page on the site's sign-in host is the same sign-in, moved in place: focus it, open nothing.
      const known = [origin, ...signInOrigins];
      const existing = context.pages().find((page) => !page.isClosed() && known.includes(originOf(page.url()) ?? ""));
      if (existing !== undefined) {
        await Promise.race([existing.bringToFront(), deadline]);
        return;
      }
      const page = await Promise.race([context.newPage(), deadline]);
      await Promise.race([page.goto(origin, { waitUntil: "domcontentloaded" }), deadline]).catch((error: unknown) => {
        // A slow site is not a failure while the owner can see its page.
        if (page.isClosed()) throw error;
      });
      await Promise.race([page.bringToFront(), deadline]).catch(() => undefined);
    } finally {
      clearTimeout(timer);
      if (browser !== undefined) await Promise.race([browser.close().catch(() => undefined), new Promise((r) => setTimeout(r, 3000))]);
      else void connecting.then((late) => late.close()).catch(() => undefined);
    }
  };
}
