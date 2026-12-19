import { join } from "node:path";
import { PontixError, mcpSecretName, toolFingerprint, type McpHttpServerConfig, type McpServerConfig, type McpStdioServerConfig } from "@pontix/core";
import type { Logger } from "@pontix/core";
import type {
  HttpConnection,
  InstallOptions,
  InstallRequest,
  InstalledServer,
  StdioLaunch,
  StdioLaunchOptions,
  StdioLaunchRequest,
  UpstreamInfo,
  UpstreamTool,
} from "@pontix/mcp-runtime";

/**
 * "Test connection" for an external MCP server (#176, #201). A stdio server is
 * installed at its pinned version, started exactly as `pontix serve` would, its
 * tools listed, and stopped. A remote (http) server is connected to with the
 * same headers, secrets and no-redirect rule the running hub uses, its tools
 * listed, and closed: there is nothing to install and nothing to pin.
 *
 * It runs in the panel's process, so it shares the install directory with the
 * running server (`PONTIX_DATA_DIR` is the same in the Docker image, where the
 * two are separate processes). That is safe because the installer builds in a
 * private staging directory and renames it into place: when both want the same
 * version, one publishes and the other finds a complete install and uses it.
 * What stays open is the installer's documented cross-process window (two
 * processes that both find an incomplete directory at once); the loser fails
 * with `install_incomplete` and the owner presses the button again.
 */

/** The parts of the runtime a test uses, injectable so a test of the panel never touches npm or spawns a child. */
export interface McpTestDeps {
  readonly install: (request: InstallRequest, options: InstallOptions) => Promise<InstalledServer>;
  readonly prepareLaunch: (request: StdioLaunchRequest, options: StdioLaunchOptions) => Promise<StdioLaunch>;
  /** Resolves a remote server's headers (and so its secrets) as the hub does: `prepareHttpConnection`. */
  readonly prepareHttp: (id: string, config: McpHttpServerConfig, resolveSecret: (key: string) => string | undefined) => Promise<HttpConnection>;
  /** `launch` is what either kind of server hands over: a transport factory and the secrets to scrub. */
  readonly createClient: (launch: HttpConnection, serverId: string, timeoutMs: number) => TestClient;
  /** Cuts every secret value out of a text; the runtime's `scrubSecrets`. */
  readonly scrub: (text: string, secrets: readonly string[]) => string;
  /** Whether the error is one the installer or the launcher wrote to be shown (`McpInstallError`, `McpLaunchError`). */
  readonly isOwnError: (error: unknown) => error is Error & { readonly kind: string };
}

/** What a test needs of `UpstreamClient`. */
export interface TestClient {
  connect(): Promise<UpstreamInfo>;
  listTools(): Promise<readonly UpstreamTool[]>;
  close(): Promise<void>;
}

export interface McpTestLimits {
  /** For `npm install`: the first test of a version downloads it. */
  readonly installTimeoutMs: number;
  /** For the handshake and each page of the tool list. */
  readonly connectTimeoutMs: number;
  /** For connecting and listing together, so a server that answers just often enough cannot hold the button forever. */
  readonly sessionTimeoutMs: number;
  /** How long closing may take: killing the child must not hold the answer. */
  readonly closeTimeoutMs: number;
}

export const DEFAULT_TEST_LIMITS: McpTestLimits = {
  installTimeoutMs: 120_000,
  connectTimeoutMs: 20_000,
  sessionTimeoutMs: 60_000,
  closeTimeoutMs: 5_000,
};

const MAX_MESSAGE_CHARS = 500;

export type McpAccess = "read-only" | "writes";

export interface TestedTool {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema: unknown;
  readonly annotations: Readonly<Record<string, unknown>>;
  /** `toolFingerprint` of the tool as listed: what a write consent must name. */
  readonly fingerprint: string;
  /** `read-only` only when the upstream says `readOnlyHint: true`; anything else may write. */
  readonly access: McpAccess;
  /**
   * A tool that may write and does not say it is non-destructive. MCP defaults
   * `destructiveHint` to true, so a write tool with no hint counts as destructive.
   */
  readonly destructive: boolean;
  /** Whether Pontix would serve it now: the owner's choice, else the read-only default. */
  readonly enabled: boolean;
  /** A write tool whose stored consent matches this exact fingerprint. Always false for a read-only tool. */
  readonly consented: boolean;
}

export type McpTestOutcome =
  | {
      readonly ok: true;
      readonly server: UpstreamInfo;
      /** What npm recorded, for a stdio server. A remote server has no package to pin, so there is none. */
      readonly integrity?: {
        /** What the config pins, or null. */
        readonly pinned: string | null;
        /** What npm recorded for the installed package: the value to pin. Testing never pins it. */
        readonly observed: string;
      };
      /** The package declares a Node the panel is not running. A notice: the server started and answered. */
      readonly nodeMismatch?: { readonly required: string; readonly running: string };
      readonly toolCount: number;
      readonly tools: readonly TestedTool[];
    }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

/**
 * `PONTIX_MCP_SERVERS_DIR`, else `<PONTIX_DATA_DIR>/mcp-servers`: the same rule
 * as the runtime's `mcpServersDir`, restated so the panel's entry point does not
 * load the MCP SDK to start. A test pins the two together.
 */
export function mcpServersRoot(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const explicit = env["PONTIX_MCP_SERVERS_DIR"];
  if (explicit !== undefined && explicit !== "") return explicit;
  const data = env["PONTIX_DATA_DIR"];
  return data !== undefined && data !== "" ? join(data, "mcp-servers") : undefined;
}

export async function defaultDeps(): Promise<McpTestDeps> {
  // Loaded when first used: the panel starts without the MCP SDK, like its other uses of the runtime.
  const runtime = await import("@pontix/mcp-runtime");
  return {
    install: runtime.installStdioServer,
    prepareLaunch: runtime.prepareStdioLaunch,
    prepareHttp: (id, config, resolveSecret) => runtime.prepareHttpConnection(id, config, resolveSecret),
    createClient: (launch, serverId, timeoutMs) =>
      new runtime.UpstreamClient(launch.makeTransport, { serverId, connectTimeoutMs: timeoutMs, secrets: launch.secrets }),
    scrub: runtime.scrubSecrets,
    isOwnError: (error): error is Error & { readonly kind: string } =>
      error instanceof runtime.McpInstallError || error instanceof runtime.McpLaunchError,
  };
}

export interface McpTestRequest {
  readonly id: string;
  readonly config: McpStdioServerConfig;
  /** The directory every external server's installs live in. */
  readonly rootDir: string;
  /** Reads one secret of this server by its `mcp.<id>.<name>` key. */
  readonly resolveSecret: (key: string) => string | undefined;
  /** Where a failure's details and the child's own stderr lines go: the panel's log, never the answer. */
  readonly logger: Pick<Logger, "warn">;
}

export interface McpHttpTestRequest {
  readonly id: string;
  readonly config: McpHttpServerConfig;
  /** Reads one secret of this server by its `mcp.<id>.<name>` key. */
  readonly resolveSecret: (key: string) => string | undefined;
  /** Where a failure's details go: the panel's log, never the answer. */
  readonly logger: Pick<Logger, "warn">;
}

class DeadlineError extends Error {}

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeadlineError()), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Connects, lists and answers, or fails as the owner is told. The caller closes the client it passed in `own`. */
async function listTools(live: TestClient, limits: McpTestLimits) {
  return within((async () => ({ server: await live.connect(), tools: await live.listTools() }))(), limits.sessionTimeoutMs);
}

export async function testStdioServer(request: McpTestRequest, deps: McpTestDeps, limits: McpTestLimits): Promise<McpTestOutcome> {
  const { id, config } = request;
  let client: TestClient | undefined;
  let secrets: readonly string[] = [];
  try {
    const installed = await deps.install(
      {
        serverId: id,
        package: config.package,
        version: config.version,
        integrity: config.integrity,
        bin: config.bin,
      },
      { rootDir: request.rootDir, timeoutMs: limits.installTimeoutMs },
    );
    const launch = await deps.prepareLaunch(
      {
        serverId: id,
        install: installed,
        env: config.env,
        resolveSecret: request.resolveSecret,
        // The child's stderr, already scrubbed and cut by the launcher, goes to the panel's log.
        logger: request.logger,
      },
      { rootDir: request.rootDir },
    );
    secrets = launch.secrets;
    client = deps.createClient(launch, id, limits.connectTimeoutMs);
    const live = client;
    const { server, tools } = await listTools(live, limits);
    if (installed.nodeMismatch !== undefined) {
      // Also for whoever runs the panel: the same notice the supervisor logs when the server starts.
      request.logger.warn("mcp server package declares another Node", { server: id, ...installed.nodeMismatch });
    }
    return {
      ok: true,
      server,
      integrity: { pinned: config.integrity ?? null, observed: installed.integrity },
      ...(installed.nodeMismatch === undefined ? {} : { nodeMismatch: installed.nodeMismatch }),
      toolCount: tools.length,
      tools: tools.map((tool) => describeTool(tool, config)),
    };
  } catch (error) {
    const failure = describeFailure(error, deps.isOwnError);
    // The owner gets the redacted answer; whoever runs the panel gets what happened, scrubbed.
    request.logger.warn("mcp server test failed", {
      server: id,
      errorName: error instanceof Error ? error.name : typeof error,
      code: failure.code,
      message: cut(deps.scrub(error instanceof Error ? error.message : String(error), secrets)),
    });
    return { ok: false, error: failure };
  } finally {
    // Never leave the child running, and never wait long for it to go.
    if (client !== undefined) await within(client.close(), limits.closeTimeoutMs).catch(() => undefined);
  }
}

export async function testHttpServer(request: McpHttpTestRequest, deps: McpTestDeps, limits: McpTestLimits): Promise<McpTestOutcome> {
  const { id, config } = request;
  let client: TestClient | undefined;
  let secrets: readonly string[] = [];
  try {
    // Throws `missing_secret` or `invalid_header` before anything is sent.
    const connection = await deps.prepareHttp(id, config, request.resolveSecret);
    secrets = connection.secrets;
    client = deps.createClient(connection, id, limits.connectTimeoutMs);
    const { server, tools } = await listTools(client, limits);
    return { ok: true, server, toolCount: tools.length, tools: tools.map((tool) => describeTool(tool, config)) };
  } catch (error) {
    const failure = describeFailure(error, deps.isOwnError);
    request.logger.warn("mcp server test failed", {
      server: id,
      errorName: error instanceof Error ? error.name : typeof error,
      code: failure.code,
      // Scrubbed with every value this test sent; a message that quotes a header is cut before it is logged.
      message: cut(deps.scrub(error instanceof Error ? error.message : String(error), secrets)),
    });
    // The answer is scrubbed too: the client scrubs what a server says, but a secret must not depend on that.
    return { ok: false, error: { code: failure.code, message: deps.scrub(failure.message, secrets) } };
  } finally {
    if (client !== undefined) await within(client.close(), limits.closeTimeoutMs).catch(() => undefined);
  }
}

export function describeTool(tool: UpstreamTool, config: McpServerConfig): TestedTool {
  const annotations: Record<string, unknown> = { ...(tool.annotations ?? {}) };
  const readOnly = annotations["readOnlyHint"] === true;
  const fingerprint = toolFingerprint(tool);
  const title = tool.title ?? (typeof annotations["title"] === "string" ? annotations["title"] : undefined);
  return {
    name: tool.name,
    ...(title === undefined ? {} : { title }),
    ...(tool.description === undefined ? {} : { description: tool.description }),
    inputSchema: tool.inputSchema,
    annotations,
    fingerprint,
    access: readOnly ? "read-only" : "writes",
    destructive: !readOnly && annotations["destructiveHint"] !== false,
    enabled: config.tools[tool.name] ?? readOnly,
    consented: !readOnly && config.writeConsent?.[tool.name]?.fingerprint === fingerprint,
  };
}

function cut(text: string): string {
  return text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)}...` : text;
}

/**
 * A failure as the owner sees it. A deadline, a `PontixError` (the client cut and
 * scrubbed its message) and the installer's and launcher's own errors (written
 * to be shown, and recognised by `isOwnError`) keep their code and message, cut
 * to a bounded length. Anything else is reported as a fixed generic message and
 * only the log has the details.
 */
export function describeFailure(
  error: unknown,
  isOwnError: McpTestDeps["isOwnError"],
): { code: string; message: string } {
  if (error instanceof DeadlineError) return { code: "timeout", message: "The server did not answer in time." };
  if (error instanceof PontixError) return { code: error.code, message: cut(error.message) };
  if (isOwnError(error)) return { code: error.kind, message: cut(error.message) };
  return { code: "test_failed", message: "The test could not be completed." };
}

/** The secret a `mcp.<id>.<name>` reference names, read from the store through `read(name)`. */
export function secretResolver(id: string, read: (name: string) => string | undefined): (key: string) => string | undefined {
  return (key) => {
    const name = mcpSecretName(id, key);
    return name === undefined ? undefined : read(name);
  };
}
