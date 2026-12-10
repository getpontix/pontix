import { HttpClient, TtlCache, type AdapterContext, type AdapterSession } from "@pontix/core/adapter";
import type { Gtfs } from "./gtfs.js";
import { ADAPTER_ID } from "./ids.js";
import { SalesSite, type FareSearchParams } from "./sales-site.js";
import type { FareSearchResult } from "./fares.js";
import { assertFeed, FEED_PATHS, type FeedName } from "./realtime.js";
import { loadTimetable, TIMETABLE_PATH } from "./timetable.js";

/** Where the static timetable (GTFS) is published. */
export const TIMETABLE_ORIGIN = "https://ssl.renfe.com";
/** Where the real-time feeds are. */
export const REALTIME_ORIGIN = "https://gtfsrt.renfe.com";

/** The feeds refresh every few seconds; half a minute keeps a chatty model from hammering them. */
export const FEED_TTL_MS = 30_000;

/** After a failed refresh, how long the previous timetable is served before Renfe is asked again. */
export const STALE_RETRY_MS = 15 * 60 * 1000;

/** The timetable is regenerated about once a day, so a day is as fresh as it gets. */
export const TIMETABLE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * What every tool in this connector is handed.
 *
 * Its own module, because each tool file needs the type and `index.ts` needs
 * the tools; the other way round would be a cycle.
 */
export interface RenfeSession extends AdapterSession {
  /** The parsed timetable. Shared by concurrent callers and kept for a day. */
  timetable(): Promise<Gtfs>;
  /** One real-time feed as Renfe published it. Kept for 30 seconds, and shared by concurrent callers. */
  feed(name: FeedName): Promise<unknown>;
  /** One-way fares from the sales site: one search with its own cookies, nothing kept between calls. */
  fares(params: FareSearchParams): Promise<FareSearchResult>;
}

function client(context: AdapterContext, baseUrl: string): HttpClient {
  return new HttpClient({
    baseUrl,
    adapterId: ADAPTER_ID,
    limiter: context.limiter,
    logger: context.logger,
    // Open data, no account: the one thing sent is an honest identification.
    defaultHeaders: { "user-agent": "pontix-renfe (open data client)" },
    // The timetable archive is about 0.7 MB; the default 15 s is generous but
    // a slow link should not turn into a failed tool call for it.
    timeoutMs: 30_000,
  });
}

export async function createSession(context: AdapterContext): Promise<RenfeSession> {
  const staticHttp = client(context, TIMETABLE_ORIGIN);
  const realtimeHttp = client(context, REALTIME_ORIGIN);
  const salesSite = new SalesSite(context);
  const feeds = new TtlCache<unknown>(FEED_TTL_MS, 8);
  const feedsLoading = new Map<FeedName, Promise<unknown>>();

  function feed(name: FeedName): Promise<unknown> {
    const cached = feeds.get(name);
    if (cached !== undefined) return Promise.resolve(cached);

    let pending = feedsLoading.get(name);
    if (pending === undefined) {
      pending = realtimeHttp
        .requestJson<unknown>(FEED_PATHS[name])
        .then((payload) => {
          // A rejected feed is never cached: the next call asks Renfe again.
          assertFeed(payload, name);
          feeds.set(name, payload);
          return payload;
        })
        .finally(() => {
          feedsLoading.delete(name);
        });
      feedsLoading.set(name, pending);
    }
    return pending;
  }

  // Per session, never module scope: two accounts of an adapter share a process.
  const parsed = new TtlCache<Gtfs>(TIMETABLE_TTL_MS, 1);
  let loading: Promise<Gtfs> | undefined;
  let lastGood: Gtfs | undefined;
  let retryAfter = 0;

  async function timetable(): Promise<Gtfs> {
    const fresh = parsed.get("timetable");
    if (fresh !== undefined) return fresh;
    // Renfe's file is down and the previous copy is being served: do not ask again on every call.
    if (lastGood !== undefined && Date.now() < retryAfter) return lastGood;

    // One download however many tools ask at once.
    loading ??= loadTimetable(staticHttp)
      .then((gtfs) => {
        parsed.set("timetable", gtfs);
        lastGood = gtfs;
        retryAfter = 0;
        return gtfs;
      })
      .catch((error: unknown) => {
        // Yesterday's timetable beats no timetable when Renfe's file is down.
        if (lastGood !== undefined) {
          retryAfter = Date.now() + STALE_RETRY_MS;
          context.logger.warn("could not refresh the timetable; serving the previous one", { adapterId: ADAPTER_ID });
          return lastGood;
        }
        throw error;
      })
      .finally(() => {
        loading = undefined;
      });
    return await loading;
  }

  return {
    timetable,
    feed,
    fares: (params) => salesSite.searchFares(params),
    async healthcheck(): Promise<void> {
      // The headers are enough to prove the file is there; the archive itself
      // is only downloaded and parsed when a tool needs it.
      const response = await staticHttp.request(TIMETABLE_PATH);
      await response.body?.cancel();
    },
    async close(): Promise<void> {
      parsed.clear();
      feeds.clear();
    },
  };
}
