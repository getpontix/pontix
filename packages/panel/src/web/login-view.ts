/**
 * The sign-in browser tab (the Docker sidecar's viewer) that this page opened.
 *
 * Held so it can be closed when the sign-in ends: the panel tells people "the
 * window closes by itself", and a tab left open on a finished sign-in reads as
 * one still waiting. Every link to the viewer goes through here, wherever it is
 * drawn, so there is one tab and one place that closes it.
 */
let viewUrl: string | null = null;
// The viewer's login, kept apart from every address the page draws. It is read
// only to open the window, so no href, text or title ever carries it.
let viewLogin: { username: string; password: string } | null = null;
let opened: Window | null = null;

/** Set from what the server reports; null when sign-ins run on this machine. */
export function setLoginViewUrl(url: string | null, openUrl: string | null = null): void {
  viewUrl = url;
  viewLogin = null;
  if (url === null || openUrl === null) return;
  try {
    const credentialed = new URL(openUrl);
    // Only for the same origin: never hand a login to some other address.
    if (credentialed.origin === new URL(url).origin && credentialed.password !== "") {
      viewLogin = { username: credentialed.username, password: credentialed.password };
    }
  } catch {
    // Not a URL: open the plain address.
  }
}

/** The address to open: the one asked for, signed in when it is the viewer's. */
function withLogin(href: string): string {
  if (viewLogin === null || !isLoginView(href)) return href;
  const url = new URL(href);
  url.username = viewLogin.username;
  url.password = viewLogin.password;
  return url.toString();
}

/** Whether an address is the sign-in browser's, by origin. */
export function isLoginView(href: string): boolean {
  if (viewUrl === null) return false;
  try {
    return new URL(href).origin === new URL(viewUrl).origin;
  } catch {
    return false;
  }
}

/**
 * Opens the viewer, or brings back the tab already open.
 *
 * The opener is kept, unlike every other tab the panel opens: Chrome refuses
 * to close a cross-origin tab whose opener was cut (measured: `close()` is
 * ignored and `closed` stays false), so cutting it is what kept the tab open.
 * What keeping it exposes is small and bounded: the page that gets the opener
 * is the viewer the operator's own compose file runs, and the sites signed in
 * to are drawn inside it as pixels, so none of their script ever runs in a
 * window that could reach back here.
 */
export function openLoginView(url: string): void {
  if (opened !== null && !opened.closed) {
    opened.focus();
    return;
  }
  // A window sized for a sign-in form: with no size, some browsers (Orca's
  // among them) open a small popup the form does not fit in.
  const width = Math.min(1280, window.screen.availWidth);
  const height = Math.min(900, window.screen.availHeight);
  opened = window.open(withLogin(url), "_blank", `popup,width=${width},height=${height}`);
}

/** Whether the viewer this page opened is still open: false when it was blocked or closed. */
export function isLoginViewOpen(): boolean {
  return opened !== null && !opened.closed;
}

/** Closes the viewer tab this page opened, if it is still open. */
export function closeLoginView(): void {
  if (opened !== null && !opened.closed) opened.close();
  opened = null;
}

/** Makes a plain left click on a link to the viewer open it through `openLoginView`. */
export function routeThroughLoginView(link: HTMLAnchorElement): void {
  link.addEventListener("click", (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openLoginView(link.href);
  });
}
