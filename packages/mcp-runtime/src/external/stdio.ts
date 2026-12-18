import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import type { Logger, McpStdioServerConfig } from "@pontix/core";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { scrubSecrets } from "./client.js";
import type { InstalledServer } from "./install.js";
import { PRIVATE_DIR, serverDir } from "./install.js";

/**
 * How an external stdio server is started (issue #176, Security model).
 *
 * The child gets an environment built from scratch, not Pontix's: only what the
 * owner declared for it, `PATH`, `NODE_ENV` and a `HOME` of its own. That keeps
 * Pontix's secret key and the other servers' secrets out of the child's own
 * environment and off its command line. It is process separation, NOT a
 * sandbox: the child runs as the same user as Pontix, so a hostile package can
 * still read `/proc/<ppid>/environ` and every file under the data directory.
 * The threat model is a trusted, pinned package (exact version, integrity
 * checked, no install scripts); the per-server directories are mode 0700 only
 * to keep other local users out. The child's stdout is the protocol's, so
 * nothing here ever writes to Pontix's stdout; its stderr is read line by line,
 * cut and scrubbed, and goes to the logger.
 */

/** Longest stderr line kept, so a server that prints a megabyte cannot flood the log. */
export const MAX_STDERR_LINE_CHARS = 500;

/** A line that never ends is cut here instead of growing the buffer without bound. */
export const MAX_PENDING_STDERR_CHARS = 8_192;

/**
 * Names the SDK's stdio transport copies from Pontix's own environment unless
 * told otherwise (`getDefaultEnvironment`). They are not secrets, but the child
 * should see only what was granted, so each is cleared explicitly.
 */
const SDK_INHERITED = ["LOGNAME", "SHELL", "TERM", "USER"] as const;

export type McpLaunchErrorKind = "missing_secret" | "reserved_env" | "invalid_header";

/** Thrown when the child's environment cannot be built. The message names the key, never a value. */
export class McpLaunchError extends Error {
  constructor(
    readonly kind: McpLaunchErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "McpLaunchError";
  }
}

export interface StdioLaunchRequest {
  readonly serverId: string;
  readonly install: Pick<InstalledServer, "dir" | "command" | "args">;
  /** The config's declared env: literals, and references into the `SecretStore`. */
  readonly env: McpStdioServerConfig["env"];
  /** Reads one `SecretStore` key; `undefined` when it is not set. */
  readonly resolveSecret: (key: string) => string | undefined | Promise<string | undefined>;
  readonly logger: Pick<Logger, "warn">;
}

export interface StdioLaunchOptions {
  /** The directory that holds every server's files; the child's `HOME` lives under `<rootDir>/<serverId>/home`. */
  readonly rootDir: string;
  /** Where `PATH` and `NODE_ENV` are read from. Defaults to `process.env`. */
  readonly parentEnv?: Readonly<Record<string, string | undefined>>;
  /** Longest unterminated stderr line held before it is cut. Tests lower it. */
  readonly maxPendingStderrChars?: number;
}

export interface StdioLaunch {
  /** A fresh transport (and so a fresh child) per call: a failed client stays closed. */
  readonly makeTransport: () => StdioClientTransport;
  /** Every secret value in the child's environment, for scrubbing what the child says. */
  readonly secrets: readonly string[];
}

/** The exact environment of the child, and the secret values in it. Exported for the tests that prove the allowlist. */
export async function buildChildEnv(
  request: Pick<StdioLaunchRequest, "env" | "resolveSecret">,
  home: string,
  parentEnv: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly env: Record<string, string>; readonly secrets: readonly string[] }> {
  const env: Record<string, string> = {};
  const secrets: string[] = [];
  const path = parentEnv["PATH"];
  if (path !== undefined) env["PATH"] = path;
  env["NODE_ENV"] = parentEnv["NODE_ENV"] ?? "production";

  for (const [name, source] of Object.entries(request.env)) {
    if (name === "HOME") {
      throw new McpLaunchError("reserved_env", "HOME is set by Pontix for each server and cannot be declared.");
    }
    if ("secret" in source) {
      const value = await request.resolveSecret(source.secret);
      // An empty variable would look configured and fail somewhere harder to read.
      if (value === undefined || value === "") {
        throw new McpLaunchError("missing_secret", `The secret "${source.secret}" for ${name} is not set.`);
      }
      env[name] = value;
      secrets.push(value);
    } else {
      env[name] = source.value;
    }
  }
  env["HOME"] = home;
  return { env, secrets };
}

/**
 * Splits a chunk stream into lines; a trailing partial line waits for its
 * newline or the end. A line that outgrows `maxPending` is cut, but never
 * through a secret: the buffer is scrubbed first, and the last `hold`
 * characters (one fewer than the longest secret) stay pending, so a secret that
 * straddles the cut is completed by the next chunk and scrubbed then.
 */
function lineSplitter(
  onLine: (line: string) => void,
  { scrub, hold, maxPending }: { scrub: (text: string) => string; hold: number; maxPending: number },
): { push(chunk: string): void; end(): void } {
  let pending = "";
  return {
    push(chunk) {
      pending += chunk;
      let newline = pending.indexOf("\n");
      while (newline !== -1) {
        onLine(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
        newline = pending.indexOf("\n");
      }
      if (pending.length > maxPending) {
        const clean = scrub(pending);
        const cut = Math.max(clean.length - hold, 1);
        onLine(clean.slice(0, cut));
        pending = clean.slice(cut);
      }
    },
    end() {
      if (pending.length > 0) onLine(pending);
      pending = "";
    },
  };
}

export async function prepareStdioLaunch(request: StdioLaunchRequest, options: StdioLaunchOptions): Promise<StdioLaunch> {
  const home = join(serverDir(options.rootDir, request.serverId), "home");
  await mkdir(home, { recursive: true, mode: PRIVATE_DIR });
  const { env, secrets } = await buildChildEnv(request, home, options.parentEnv ?? process.env);
  // The transport merges its own defaults under `env`. An `undefined` value is
  // dropped by the spawn, which is how those names are kept out of the child.
  const cleared = Object.fromEntries(SDK_INHERITED.map((name) => [name, undefined])) as unknown as Record<string, string>;

  return {
    secrets,
    makeTransport: () => {
      const transport = new StdioClientTransport({
        command: request.install.command,
        args: [...request.install.args],
        cwd: request.install.dir,
        env: { ...cleared, ...env },
        stderr: "pipe",
      });
      const lines = lineSplitter((line) => {
        const text = line.replace(/\r$/, "");
        if (text.trim() === "") return;
        // Scrub first, then cut: cutting first could leave half a secret behind.
        const scrubbed = scrubSecrets(text, secrets);
        const kept = scrubbed.length > MAX_STDERR_LINE_CHARS ? `${scrubbed.slice(0, MAX_STDERR_LINE_CHARS)}...` : scrubbed;
        request.logger.warn("mcp server stderr", { server: request.serverId, line: kept });
      }, {
        scrub: (text) => scrubSecrets(text, secrets),
        hold: Math.max(0, ...secrets.map((secret) => secret.length - 1)),
        maxPending: options.maxPendingStderrChars ?? MAX_PENDING_STDERR_CHARS,
      });
      // `stderr` is a PassThrough created with the transport, so it is there before the child starts.
      const stderr = transport.stderr as Readable | null;
      stderr?.setEncoding("utf8");
      stderr?.on("data", (chunk: string) => lines.push(chunk));
      stderr?.on("end", () => lines.end());
      return transport;
    },
  };
}
