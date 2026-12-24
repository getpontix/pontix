import { describe, expect, it } from "vitest";
import { openSignInPage, type SignInBrowser, type SignInPage } from "./sign-in-page.js";

/** The page opener against a fake browser: it only ever navigates and focuses. */

const SITE = "https://app.shop.test";

function fakePage(url: string, log: string[], name: string, closed = false): SignInPage {
  return {
    url: () => url,
    goto: async (to) => void log.push(`${name} goto ${to}`),
    bringToFront: async () => void log.push(`${name} front`),
    isClosed: () => closed,
  };
}

function fakeBrowser(pages: SignInPage[], log: string[], contexts = 1): SignInBrowser {
  const context = {
    pages: () => pages,
    newPage: async () => {
      const page = fakePage("about:blank", log, "new");
      log.push("newPage");
      return page;
    },
  };
  return {
    contexts: () => (contexts === 0 ? [] : [context]),
    close: async () => void log.push("disconnect"),
  };
}

describe("opening a connector's sign-in site in the Pontix browser", () => {
  it("opens a page on the site, brings it forward, and only disconnects afterwards", async () => {
    const log: string[] = [];
    await openSignInPage(async () => fakeBrowser([], log))(SITE, "http://browser:9223");

    expect(log).toEqual(["newPage", `new goto ${SITE}`, "new front", "disconnect"]);
  });

  it("focuses a page already on the site instead of loading it again", async () => {
    const log: string[] = [];
    const pages = [fakePage("https://other.test/", log, "other"), fakePage(`${SITE}/login?step=2`, log, "site")];
    await openSignInPage(async () => fakeBrowser(pages, log))(SITE, "http://browser:9223");

    expect(log).toEqual(["site front", "disconnect"]);
  });

  it("focuses a page on a sign-in origin instead of opening a second one", async () => {
    const log: string[] = [];
    const pages = [fakePage("https://auth.shop.test/oauth/authorize?x=1", log, "auth")];
    await openSignInPage(async () => fakeBrowser(pages, log))(SITE, "http://browser:9223", ["https://auth.shop.test"]);

    expect(log).toEqual(["auth front", "disconnect"]);
  });

  it("opens the site when the page on that other host is not a declared sign-in origin", async () => {
    const log: string[] = [];
    const pages = [fakePage("https://auth.shop.test/oauth/authorize", log, "auth")];
    await openSignInPage(async () => fakeBrowser(pages, log))(SITE, "http://browser:9223");

    expect(log).toContain("newPage");
  });

  it("ignores a closed page on the site", async () => {
    const log: string[] = [];
    await openSignInPage(async () => fakeBrowser([fakePage(SITE, log, "gone", true)], log))(SITE, "http://browser:9223");

    expect(log).toContain("newPage");
  });

  it("fails when the browser has no window, and still disconnects", async () => {
    const log: string[] = [];
    await expect(openSignInPage(async () => fakeBrowser([], log, 0))(SITE, "http://browser:9223")).rejects.toThrow(/no default window/);
    expect(log).toEqual(["disconnect"]);
  });

  it("fails when it cannot connect", async () => {
    await expect(
      openSignInPage(async () => {
        throw new Error("ECONNREFUSED");
      })(SITE, "http://browser:9223"),
    ).rejects.toThrow("ECONNREFUSED");
  });
});
