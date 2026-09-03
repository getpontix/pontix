export type LogLevel = "debug" | "info" | "warn" | "error";

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * Logs to stderr on purpose: an MCP server over stdio owns stdout for the
 * protocol, so anything written there corrupts the transport.
 */
export function createLogger(level: LogLevel = "info", scope = "conduit"): Logger {
  const emit = (entry: LogLevel, message: string, meta?: Record<string, unknown>): void => {
    if (LEVEL_ORDER[entry] < LEVEL_ORDER[level]) return;
    const line = { level: entry, scope, message, ...meta };
    process.stderr.write(`${JSON.stringify(line)}\n`);
  };

  return {
    debug: (m, meta) => emit("debug", m, meta),
    info: (m, meta) => emit("info", m, meta),
    warn: (m, meta) => emit("warn", m, meta),
    error: (m, meta) => emit("error", m, meta),
  };
}
