import { join } from "node:path";
import { PontixError, mcpSecretKey, toolFingerprint, type McpServerConfig, type McpStdioServerConfig } from "@pontix/core";
import type {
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
 * "Test connection" for an external stdio MCP server (#176): install the pinned
 * version, start it exactly as `pontix serve` would, list its tools, stop it.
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
  readonly createClient: (launch: StdioLaunch, serverId: string, timeoutMs: number) => TestClient;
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
      readonly integrity: {
        /** What the config pins, or null. */
        readonly pinned: string | null;
        /** What npm recorded for the installed package: the value to pin. Testing never pins it. */
        readonly observed: string;
      };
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
    createClient: (launch, serverId, timeoutMs) =>
      new runtime.UpstreamClient(launch.makeTransport, { serverId, connectTimeoutMs: timeoutMs, secrets: launch.secrets }),
  };
}

export interface McpTestRequest {
  readonly id: string;
  readonly config: McpStdioServerConfig;
  /** The directory every external server's installs live in. */
  readonly rootDir: string;
  /** Reads one secret of this server by its `mcp.<id>.<name>` key. */
  readonly resolveSecret: (key: string) => string | undefined;
}

class DeadlineError extends Error {}

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeadlineError()), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export async function testStdioServer(request: McpTestRequest, deps: McpTestDeps, limits: McpTestLimits): Promise<McpTestOutcome> {
  const { id, config } = request;
  let client: TestClient | undefined;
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
        // What the child prints is for the running server's log; a test has nowhere to show it.
        logger: { warn: () => undefined },
      },
      { rootDir: request.rootDir },
    );
    client = deps.createClient(launch, id, limits.connectTimeoutMs);
    const live = client;
    const { server, tools } = await within(
      (async () => ({ server: await live.connect(), tools: await live.listTools() }))(),
      limits.sessionTimeoutMs,
    );
    return {
      ok: true,
      server,
      integrity: { pinned: config.integrity ?? null, observed: installed.integrity },
      toolCount: tools.length,
      tools: tools.map((tool) => describeTool(tool, config)),
    };
  } catch (error) {
    return { ok: false, error: describeFailure(error) };
  } finally {
    // Never leave the child running, and never wait long for it to go.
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

/**
 * A failure as the owner sees it: a code and a message the sources already made
 * safe (the installer, the launcher and the client never put a secret or a
 * stack in theirs). Anything else is reported by its name only.
 */
export function describeFailure(error: unknown): { code: string; message: string } {
  const cut = (text: string) => (text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)}...` : text);
  if (error instanceof DeadlineError) return { code: "timeout", message: "The server did not answer in time." };
  if (error instanceof PontixError) return { code: error.code, message: cut(error.message) };
  if (error instanceof Error && "kind" in error && typeof (error as { kind: unknown }).kind === "string") {
    // McpInstallError and McpLaunchError: a kind and a message written to be shown.
    return { code: (error as { kind: string }).kind, message: cut(error.message) };
  }
  return { code: "test_failed", message: "The test could not be completed." };
}

/** The secret a `mcp.<id>.<name>` reference names, read from the store through `read(name)`. */
export function secretResolver(id: string, read: (name: string) => string | undefined): (key: string) => string | undefined {
  const head = mcpSecretKey(id, "");
  return (key) => (key.startsWith(head) ? read(key.slice(head.length)) : undefined);
}
