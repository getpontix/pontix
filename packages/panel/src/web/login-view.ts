/**
 * The sign-in browser tab (the Docker sidecar's viewer) that this page opened.
 *
 * Held so it can be closed when the sign-in ends: the panel tells people "the
 * window closes by itself", and a tab left open on a finished sign-in reads as
 * one still waiting. Every link to the viewer goes through here, wherever it is
 * drawn, so there is one tab and one place that closes it.
 */
let viewUrl: string | null = null;
let opened: Window | null = null;

/** Set from what the server reports; null when sign-ins run on this machine. */
export function setLoginViewUrl(url: string | null): void {
  viewUrl = url;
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
 * Without `noopener`, then cut loose: with it `window.open` returns null and
 * the tab could never be closed. Severing the opener keeps the viewer from
 * reaching back into the panel all the same (see `openTab`).
 */
export function openLoginView(url: string): void {
  if (opened !== null && !opened.closed) {
    opened.focus();
    return;
  }
  const tab = window.open(url, "_blank");
  if (tab === null) return;
  tab.opener = null;
  opened = tab;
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
