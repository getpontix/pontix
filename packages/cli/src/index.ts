#!/usr/bin/env node
import { qualifiedToolName, serveAdapter } from "@conduit/mcp-runtime";
import type { LogLevel } from "@conduit/core";
import { loadAdapter } from "./registry.js";

const USAGE = `conduit — MCP connectors for services without an official API

Usage:
  conduit serve <adapter-id> [--allow-writes] [--rpm <n>] [--log-level <level>] [--env-file <path>]
  conduit inspect <adapter-id>

Credentials come from the environment, or from a file named with --env-file.
No file is read implicitly. See .env.example.
`;

async function main(argv: readonly string[]): Promise<void> {
  const [command, adapterId, ...rest] = argv;

  if (command === undefined || command === "--help" || command === "-h") {
    process.stdout.write(USAGE);
    return;
  }

  if (adapterId === undefined) {
    throw new Error(`Command "${command}" requires an adapter id.`);
  }

  loadCredentialFile(rest);
  const adapter = await loadAdapter(adapterId);

  if (command === "inspect") {
    // stdout is free here: inspect does not speak MCP.
    process.stdout.write(
      `${JSON.stringify(
        {
          id: adapter.id,
          displayName: adapter.displayName,
          homepage: adapter.homepage,
          sourceKind: adapter.sourceKind,
          credentials: adapter.credentials.fields.map((f) => f.env),
          tools: adapter.tools.map((t) => ({
            name: qualifiedToolName(adapter.id, t.name),
            readOnly: t.readOnly,
          })),
        },
        null,
        2,
      )}\n`,
    );
    return;
  }

  if (command !== "serve") {
    throw new Error(`Unknown command "${command}".`);
  }

  await serveAdapter(adapter, {
    allowWrites: rest.includes("--allow-writes"),
    requestsPerMinute: readNumberFlag(rest, "--rpm"),
    logLevel: readFlag(rest, "--log-level") as LogLevel | undefined,
  });
}

/**
 * Reads credentials from a file the operator NAMED, so they need not sit in an
 * MCP client's config. An implicit `./.env` would let whatever directory you run
 * from set a variable you did not — an adapter's base URL among them — and send
 * a login carrying real credentials elsewhere. The environment still wins.
 */
function loadCredentialFile(argv: readonly string[]): void {
  const path = readFlag(argv, "--env-file");
  if (path !== undefined) process.loadEnvFile(path);
}

function readFlag(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
}

function readNumberFlag(argv: readonly string[], flag: string): number | undefined {
  const raw = readFlag(argv, flag);
  if (raw === undefined) return undefined;

  // `Number("abc")` is NaN, and a NaN reaching the rate limiter used to spin
  // the process in a hot loop with no output at all. Reject it here instead.
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${flag} expects a number, got "${raw}".`);
  return value;
}

main(process.argv.slice(2)).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  // Exiting from inside the write can truncate it: a write to a pipe is
  // asynchronous, so anyone piping conduit's output would lose the reason it
  // failed. Wait for the flush, then exit.
  process.stderr.write(`${message}\n`, () => process.exit(1));
});
