import {
  PontixError,
  RateLimiter,
  createLogger,
  resolveCredentials,
  type Adapter,
  type AdapterContext,
  type AdapterSession,
  type CredentialSource,
  type LogLevel,
} from "@pontix/core";
import { BrowserPool, persistFor, refusingFileStore, type CredentialWriter } from "@pontix/mcp-runtime";

/**
 * Does this connector's login actually work, right now?
 *
 * The question somebody has the moment they finish typing a password, and the
 * one nothing could answer: a credential typed into the panel was only tested
 * by restarting the MCP client and seeing whether the module came up. That is a
 * slow way to find out you had a typo, and it says nothing about *why* — a
 * wrong password and a service having a bad afternoon look identical from
 * there.
 *
 * One login and nothing else. Deliberately not a capture run: this must be safe
 * to press, so it calls no tool and reads no data. The
 * healthcheck is what every module already runs at startup, so a check that
 * passes is a module that will start. The one write it can make is a credential the
 * service rotated while logging in.
 */
export interface CheckReport {
  readonly module: string;
  /** Present only for an account other than the primary one, so the primary's report is what it always was. */
  readonly account?: string;
  readonly ok: boolean;
  /** The error taxonomy's own code, which is the part worth acting on. */
  readonly code?: string;
  readonly problem?: string;
  /**
   * Which half of the attempt failed.
   *
   * The code alone cannot say it. `AuthSession` reports a rejected login as
   * `auth_required`, because from inside a running server that is the truth —
   * the operator has to act and retrying is pointless. But "credentials are
   * required" and "the service refused these credentials" are opposite things
   * to somebody who just typed a password, and only this function knows which
   * happened: a field that is absent throws before there is anything to send.
   */
  readonly stage?: "credentials" | "login";
}

export async function checkModule(
  adapter: Adapter<AdapterSession>,
  env: NodeJS.ProcessEnv,
  store: CredentialSource | undefined,
  logLevel: LogLevel,
  /** Another account of the connector; absent for the primary one. */
  account?: string,
  /**
   * Where a credential the connector rotates during the check is saved. Without
   * it the rotation is logged and dropped, which for a realm that revokes a
   * refresh token on use would leave the stored one dead.
   */
  writer?: CredentialWriter,
): Promise<CheckReport> {
  const who = account === undefined ? {} : { account };
  const logger = createLogger(logLevel, adapter.id);
  let session: AdapterSession | undefined;
  let browsers: BrowserPool | undefined;

  let browser: AdapterContext["browser"];
  let stage: "credentials" | "login" = "credentials";
  try {
    const credentials = resolveCredentials(adapter.credentials, env, adapter.id, store, account);
    stage = "login";
    // The browser a connector with `browserOrigins` runs in, built as the server
    // builds it, so a `verify` that reads the owner's sign-in has somewhere to
    // look. Left out when there is none: the connector then reports it itself.
    const origins = adapter.browserOrigins;
    if (origins !== undefined) {
      const pool = new BrowserPool(env);
      browsers = pool;
      if (await pool.available()) {
        browser = pool.host(adapter.id, origins, account, {
          sharedContext: adapter.humanCheck !== undefined,
          ...(adapter.browserAuth === undefined ? {} : { auth: adapter.browserAuth, keepSignedOutPage: true }),
        });
      }
    }
    const context: AdapterContext = {
      ...(browser === undefined ? {} : { browser }),
      credentials,
      logger,
      // Slow on purpose, and it costs nothing here: this makes one call. A
      // button somebody can press repeatedly must not become a way to hammer
      // a login endpoint.
      limiter: new RateLimiter(10),
      // A check never edits what the operator typed, but a login can rotate a
      // token, and the old one may already be dead: it saves under the same
      // rules as a running server (declared fields, never over an
      // environment-sourced value, a failed write logged rather than thrown).
      persistCredential: persistFor(adapter, account, credentials, env, store, logger, {
        writer: () => writer,
        alive: () => true,
      }).persist,
      // Nothing here serves a download link, so there is nowhere to collect a file.
      files: refusingFileStore,
    };

    session = await adapter.createSession(context);
    await session.healthcheck();
    // A connector whose healthcheck is empty on purpose proves its sign-in here instead.
    await session.verify?.();
    return { module: adapter.id, ...who, ok: true };
  } catch (error: unknown) {
    // The mapped message, never the upstream payload: a wrong password must not
    // come back as whatever the service said about it.
    return {
      module: adapter.id,
      ...who,
      ok: false,
      stage,
      ...(error instanceof PontixError ? { code: error.code } : {}),
      problem: error instanceof Error ? error.message : String(error),
    };
  } finally {
    // Closed whether or not the healthcheck passed. (A browserAuth page the
    // owner turned out signed out on stays open on purpose: the panel opens
    // that site's sign-in next and focuses it instead of loading it again.) A session that opened and
    // then failed its check still holds whatever it opened.
    await session?.close().catch(() => undefined);
    await browsers?.close().catch(() => undefined);
  }
}
