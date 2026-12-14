import type { BrowserFetchInit, BrowserFetchResult, BrowserHost, BrowserPage } from "@pontix/core/adapter";

export interface FakeRequest {
  target: string;
  init: BrowserFetchInit | undefined;
}

export interface FakeBrowser {
  host: BrowserHost;
  /** Every page opened, in order, with what was fetched in it. */
  pages: { url: string; requests: FakeRequest[]; closed: boolean }[];
}

type Reply = BrowserFetchResult | ((request: FakeRequest) => BrowserFetchResult);

export const json = (value: unknown, status = 200): BrowserFetchResult => ({ status, contentType: "application/json", text: JSON.stringify(value) });
export const html = (text: string, status = 200): BrowserFetchResult => ({ status, contentType: "text/html", text });

/**
 * A browser that answers from a table: the first key a target contains wins, and a target nothing matches is a 404.
 * Every page it opens lands on `landedOn` (the page asked for by default). It records what was asked,
 * so a test can prove what the connector sent.
 */
export function fakeBrowser(routes: Readonly<Record<string, Reply>>, landedOn?: string): FakeBrowser {
  const pages: FakeBrowser["pages"] = [];
  const host: BrowserHost = {
    async open(url) {
      const record = { url, requests: [] as FakeRequest[], closed: false };
      pages.push(record);
      const page: BrowserPage = {
        url: landedOn ?? url,
        async fetch(target, init) {
          const request = { target, init };
          record.requests.push(request);
          const key = Object.keys(routes).find((candidate) => target.includes(candidate));
          if (key === undefined) return { status: 404, contentType: null, text: "" };
          const reply = routes[key] as Reply;
          return typeof reply === "function" ? reply(request) : reply;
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

/** A binary answer: what the site's invoice document looks like, labelled as JSON the way the site does. */
export const binary = (bytes: Uint8Array, status = 200): BrowserFetchResult => ({
  status,
  contentType: "application/json",
  text: "",
  base64: Buffer.from(bytes).toString("base64"),
});
