import type { BrowserFetchResult, BrowserHost, BrowserPage } from "@pontix/core/adapter";

export interface FakeBrowser {
  host: BrowserHost;
  /** Every page opened, in order, with the paths fetched in it. */
  pages: { url: string; paths: string[]; closed: boolean }[];
}

type Reply = BrowserFetchResult | ((path: string) => BrowserFetchResult);

export const json = (value: unknown, status = 200): BrowserFetchResult => ({ status, contentType: "application/json", text: JSON.stringify(value) });
export const html = (text: string, status = 200): BrowserFetchResult => ({ status, contentType: "text/html", text });

/**
 * A browser that answers from a table: the first key a path contains wins, and a path nothing matches is a 404.
 * It records what was asked, so a test can prove what the connector sent.
 */
export function fakeBrowser(routes: Readonly<Record<string, Reply>>): FakeBrowser {
  const pages: FakeBrowser["pages"] = [];
  const host: BrowserHost = {
    async open(url) {
      const record = { url, paths: [] as string[], closed: false };
      pages.push(record);
      const page: BrowserPage = {
        url,
        async fetch(path) {
          record.paths.push(path);
          const key = Object.keys(routes).find((candidate) => (candidate === "/" ? path === "/" : path.includes(candidate)));
          if (key === undefined) return { status: 404, contentType: null, text: "" };
          const reply = routes[key] as Reply;
          return typeof reply === "function" ? reply(path) : reply;
        },
        async close() {
          record.closed = true;
        },
      };
      return page;
    },
  };
  return { host, pages };
}
