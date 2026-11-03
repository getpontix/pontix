import { HttpClient, type AdapterContext, type AdapterSession } from "@conduit/core";
import { ADAPTER_ID } from "./mappers.js";

/**
 * The two hosts the service is spread across. The member signs in on the gym
 * chain's own NetPulse host, and the training data then lives on eGym's, which
 * takes a token the first one issues. They are separate overrides because a
 * test stub has to stand in for each independently.
 */
const NETPULSE_URL = "https://duetsport.netpulse.com";
const EGYM_URL = "https://mwa-api.int.api.egym.com";

/** What every tool in this connector is handed. */
export interface DuinSession extends AdapterSession {
  /** NetPulse: login, profile, and the token eGym accepts. */
  readonly http: HttpClient;
  /** eGym: catalogue, plans, workouts. */
  readonly egymHttp: HttpClient;
}

export async function createSession(context: AdapterContext): Promise<DuinSession> {
  const clientFor = (baseUrl: string): HttpClient =>
    new HttpClient({
      baseUrl,
      adapterId: ADAPTER_ID,
      limiter: context.limiter,
      logger: context.logger,
      defaultHeaders: { accept: "application/json" },
    });

  const http = clientFor(context.credentials["baseUrl"] ?? NETPULSE_URL);
  const egymHttp = clientFor(context.credentials["egymBaseUrl"] ?? EGYM_URL);

  return {
    http,
    egymHttp,
    async healthcheck(): Promise<void> {
      context.logger.warn("duin adapter is a stub; no upstream call performed");
    },
    async close(): Promise<void> {
      // No persistent connection yet.
    },
  };
}
