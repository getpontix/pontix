import {
  ConduitError,
  RateLimiter,
  createLogger,
  resolveCredentials,
  type Adapter,
  type AdapterContext,
  type AdapterSession,
  type CredentialSource,
  type LogLevel,
} from "@conduit/core";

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
 * to press, so it calls no tool, reads no data and writes nothing. The
 * healthcheck is what every module already runs at startup, so a check that
 * passes is a module that will start.
 */
export interface CheckReport {
  readonly module: string;
  readonly ok: boolean;
  /** The error taxonomy's own code, which is the part worth acting on. */
  readonly code?: string;
  readonly problem?: string;
}

export async function checkModule(
  adapter: Adapter<AdapterSession>,
  env: NodeJS.ProcessEnv,
  store: CredentialSource | undefined,
  logLevel: LogLevel,
): Promise<CheckReport> {
  const logger = createLogger(logLevel, adapter.id);
  let session: AdapterSession | undefined;

  try {
    const credentials = resolveCredentials(adapter.credentials, env, adapter.id, store);
    const context: AdapterContext = {
      credentials,
      logger,
      // Slow on purpose, and it costs nothing here: this makes one call. A
      // button somebody can press repeatedly must not become a way to hammer
      // a login endpoint.
      limiter: new RateLimiter(10),
    };

    session = await adapter.createSession(context);
    await session.healthcheck();
    return { module: adapter.id, ok: true };
  } catch (error: unknown) {
    // The mapped message, never the upstream payload: a wrong password must not
    // come back as whatever the service said about it.
    return {
      module: adapter.id,
      ok: false,
      ...(error instanceof ConduitError ? { code: error.code } : {}),
      problem: error instanceof Error ? error.message : String(error),
    };
  } finally {
    // Closed whether or not the healthcheck passed. A session that opened and
    // then failed its check still holds whatever it opened.
    await session?.close().catch(() => undefined);
  }
}
