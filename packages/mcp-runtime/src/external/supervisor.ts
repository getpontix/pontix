import { PontixError, type Logger, type McpStdioServerConfig } from "@pontix/core";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { UpstreamClient, type UpstreamClientOptions } from "./client.js";
import { installStdioServer, nodeMismatchMessage, type InstallOptions, type InstalledServer } from "./install.js";
import { McpLaunchError } from "./launch-error.js";
import { prepareStdioLaunch, type StdioLaunchOptions } from "./stdio.js";

/**
 * Keeps one external stdio server installed, running and connected (issue #176,
 * Process model and Restart and backoff).
 *
 * A client that failed or dropped stays closed, so every attempt builds a new
 * `UpstreamClient` and with it a new child. A drop or a failed connect is tried
 * again with backoff from one second up to a minute. A problem that retrying
 * cannot fix (the install, the integrity pin, a missing secret) is not retried:
 * the server stays unavailable, with the reason, until `start()` is called again.
 */

export const INITIAL_BACKOFF_MS = 1_000;
export const MAX_BACKOFF_MS = 60_000;
/** How long a connection must stay up before the backoff starts over: a server that connects and dies at once is a crash loop. */
export const STABLE_AFTER_MS = 30_000;

export type SupervisorState = "starting" | "ready" | "unavailable" | "stopped";

export interface SupervisorStatus {
  readonly state: SupervisorState;
  /** Why the server is unavailable. Messages are already scrubbed and cut by whoever raised them. */
  readonly error?: { readonly code: string; readonly message: string };
  /** When the next attempt is due (ms since epoch), while a retry is waiting. */
  readonly retryAt?: number;
}

/** What one attempt needs: a way to make a transport, and the secret values to scrub from what it says. */
export interface PreparedLaunch {
  readonly makeTransport: () => Transport;
  readonly secrets: readonly string[];
}

export interface StdioSupervisorOptions {
  readonly serverId: string;
  /**
   * Installs if needed and builds the launch. Runs again before every attempt
   * so a rotated secret is picked up. Anything it throws that is not a
   * `PontixError` is a configuration problem and is not retried.
   */
  readonly prepare: () => Promise<PreparedLaunch>;
  readonly logger: Pick<Logger, "info" | "warn">;
  readonly client?: Pick<UpstreamClientOptions, "connectTimeoutMs" | "callTimeoutMs">;
  readonly initialBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly stableAfterMs?: number;
  /** Injected so tests need no real waiting. */
  readonly timers?: {
    readonly setTimeout: (fn: () => void, ms: number) => unknown;
    readonly clearTimeout: (handle: unknown) => void;
  };
  readonly now?: () => number;
  /** Injected so tests can watch each attempt build its own client. */
  readonly createClient?: (makeTransport: () => Transport, options: UpstreamClientOptions) => UpstreamClient;
}

export type ReadyListener = (client: UpstreamClient) => void;

export class StdioSupervisor {
  private state: SupervisorState = "stopped";
  private error: SupervisorStatus["error"];
  private retryAt: number | undefined;
  private current: UpstreamClient | undefined;
  private timer: unknown;
  private stableTimer: unknown;
  /** The attempt whose outcome still counts. Cleared by the first failure, so a second report of the same one is ignored. */
  private active: symbol | undefined;
  private failures = 0;
  /** Bumped by `start()` and `stop()`: an attempt from an older generation must not touch anything. */
  private generation = 0;
  private starting: Promise<void> | undefined;
  private readonly listeners = new Set<ReadyListener>();
  private readonly initialMs: number;
  private readonly maxMs: number;
  private readonly stableMs: number;
  private readonly timers: NonNullable<StdioSupervisorOptions["timers"]>;
  private readonly now: () => number;

  constructor(private readonly options: StdioSupervisorOptions) {
    this.initialMs = options.initialBackoffMs ?? INITIAL_BACKOFF_MS;
    this.maxMs = options.maxBackoffMs ?? MAX_BACKOFF_MS;
    this.stableMs = options.stableAfterMs ?? STABLE_AFTER_MS;
    this.timers = options.timers ?? {
      setTimeout: (fn, ms) => {
        // A pending retry must not keep the process alive past a shutdown.
        const handle = setTimeout(fn, ms);
        handle.unref();
        return handle;
      },
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    };
    this.now = options.now ?? Date.now;
  }

  get status(): SupervisorStatus {
    return {
      state: this.state,
      ...(this.error === undefined ? {} : { error: this.error }),
      ...(this.retryAt === undefined ? {} : { retryAt: this.retryAt }),
    };
  }

  /** The connected client, only while `ready`. It is a different object after every reconnect. */
  get client(): UpstreamClient | undefined {
    return this.state === "ready" ? this.current : undefined;
  }

  /** Runs after every successful connect, the first and each reconnect, so tools can be listed again. */
  onReady(listener: ReadyListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Installs if needed and connects. Resolves when that first attempt has
   * finished, whatever its result: read `status` for it. Does nothing while
   * already starting or ready; from `unavailable` (even while a retry waits) or
   * `stopped` it begins again at once with a fresh backoff.
   */
  start(): Promise<void> {
    if (this.starting !== undefined && this.state === "starting") return this.starting;
    if (this.state === "ready") return Promise.resolve();
    this.cancelRetry();
    this.failures = 0;
    const generation = ++this.generation;
    this.starting = this.attempt(generation);
    return this.starting;
  }

  /** Stops retrying and closes the client, which ends the child. Safe to call twice, and while a start is pending. */
  async stop(): Promise<void> {
    this.generation++;
    this.active = undefined;
    this.cancelRetry();
    this.state = "stopped";
    this.error = undefined;
    const client = this.current;
    this.current = undefined;
    await client?.close();
  }

  private async attempt(generation: number): Promise<void> {
    this.setState("starting");
    const token = Symbol("attempt");
    this.active = token;
    let client: UpstreamClient | undefined;
    try {
      const launch = await this.options.prepare();
      if (generation !== this.generation) return;
      const clientOptions: UpstreamClientOptions = {
        serverId: this.options.serverId,
        secrets: launch.secrets,
        ...this.options.client,
        onClose: () => {
          if (generation !== this.generation || this.current !== client) return;
          this.current = undefined;
          this.fail(generation, token, new PontixError("upstream_unavailable", "The connection to the server dropped.", { adapterId: this.options.serverId }), true);
        },
        onSignInRequired: () => {
          if (generation !== this.generation || this.current !== client) return;
          const lost = client;
          this.current = undefined;
          this.fail(generation, token, new McpLaunchError("sign_in_required", "Sign-in required: sign in to this server from the Pontix panel."), false);
          void lost?.close();
        },
        onError: (error) => this.options.logger.warn("mcp server transport error", { server: this.options.serverId, code: error.code, message: error.message }),
      };
      const created = (this.options.createClient ?? ((make, o) => new UpstreamClient(make, o)))(launch.makeTransport, clientOptions);
      client = created;
      // Held while connecting so `stop()` can close a handshake in flight.
      this.current = created;
      const info = await created.connect();
      if (generation !== this.generation || this.active !== token) {
        // Stopped, or reported dropped during the handshake: either way this client is not kept.
        await created.close();
        return;
      }
      // The backoff starts over only once the connection has proved stable.
      this.stableTimer = this.timers.setTimeout(() => {
        this.stableTimer = undefined;
        if (generation === this.generation && this.active === token) this.failures = 0;
      }, this.stableMs);
      this.error = undefined;
      this.retryAt = undefined;
      this.setState("ready");
      this.options.logger.info("mcp server ready", { server: this.options.serverId, name: info.name, version: info.version });
      for (const listener of this.listeners) {
        try {
          listener(created);
        } catch (error) {
          this.options.logger.warn("mcp server ready listener failed", { server: this.options.serverId, message: error instanceof Error ? error.message : String(error) });
        }
      }
    } catch (error) {
      if (generation !== this.generation) {
        await client?.close();
        return;
      }
      if (this.current === client) this.current = undefined;
      await client?.close();
      this.fail(generation, token, error, error instanceof PontixError);
    }
  }

  private fail(generation: number, token: symbol, error: unknown, retry: boolean): void {
    // Idempotent per attempt: a drop during the handshake and the connect that
    // then rejects both land here, and must schedule one retry, not two.
    if (generation !== this.generation || this.active !== token) return;
    this.active = undefined;
    this.cancelRetry();
    const message = error instanceof Error ? error.message : String(error);
    this.error = { code: error instanceof PontixError ? error.code : (error as { kind?: string }).kind ?? "config_error", message };
    this.setState("unavailable");
    if (!retry) {
      this.retryAt = undefined;
      this.options.logger.warn("mcp server unavailable; not retrying until it is started again", { server: this.options.serverId, message });
      return;
    }
    const delay = Math.min(this.initialMs * 2 ** this.failures, this.maxMs);
    this.failures++;
    this.retryAt = this.now() + delay;
    this.options.logger.warn("mcp server unavailable; will retry", { server: this.options.serverId, message, retryInMs: delay });
    this.timer = this.timers.setTimeout(() => {
      this.timer = undefined;
      if (generation !== this.generation) return;
      this.retryAt = undefined;
      this.starting = this.attempt(generation);
    }, delay);
  }

  private setState(state: SupervisorState): void {
    this.state = state;
  }

  private cancelRetry(): void {
    if (this.stableTimer !== undefined) this.timers.clearTimeout(this.stableTimer);
    this.stableTimer = undefined;
    if (this.timer !== undefined) this.timers.clearTimeout(this.timer);
    this.timer = undefined;
    this.retryAt = undefined;
  }
}

export interface StdioServerDeps {
  readonly rootDir: string;
  readonly logger: Pick<Logger, "info" | "warn">;
  readonly resolveSecret: (key: string) => string | undefined | Promise<string | undefined>;
  /** Injected so tests do not run npm. */
  readonly install?: (request: Parameters<typeof installStdioServer>[0], options: InstallOptions) => Promise<InstalledServer>;
  readonly installOptions?: Omit<InstallOptions, "rootDir">;
  readonly launchOptions?: Omit<StdioLaunchOptions, "rootDir">;
  readonly supervisor?: Partial<Pick<StdioSupervisorOptions, "client" | "timers" | "now" | "createClient" | "initialBackoffMs" | "maxBackoffMs">>;
}

/** Wires one `mcpServers` stdio entry to its install, launch and supervisor. Nothing starts until `start()`. */
export function createStdioSupervisor(serverId: string, config: McpStdioServerConfig, deps: StdioServerDeps): StdioSupervisor {
  const install = deps.install ?? installStdioServer;
  return new StdioSupervisor({
    serverId,
    logger: deps.logger,
    ...deps.supervisor,
    prepare: async () => {
      const installed = await install(
        { serverId, package: config.package, version: config.version, integrity: config.integrity, bin: config.bin },
        { rootDir: deps.rootDir, ...deps.installOptions },
      );
      if (installed.nodeMismatch !== undefined) {
        deps.logger.warn("mcp server package declares another Node", {
          server: serverId,
          message: nodeMismatchMessage(config.package, installed.nodeMismatch),
        });
      }
      return prepareStdioLaunch(
        { serverId, install: installed, env: config.env, resolveSecret: deps.resolveSecret, logger: deps.logger },
        { rootDir: deps.rootDir, ...deps.launchOptions },
      );
    },
  });
}
