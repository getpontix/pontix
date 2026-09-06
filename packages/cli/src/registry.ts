import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Adapter, AdapterSession } from "@conduit/core";

const ADAPTER_PREFIX = "adapter-";

/**
 * Adapters are loaded by package name at runtime rather than imported
 * statically: installing a connector must not require rebuilding the CLI,
 * and a broken adapter must not stop the others from loading.
 */
export async function loadAdapter(id: string): Promise<Adapter<AdapterSession>> {
  const packageName = `@conduit/${ADAPTER_PREFIX}${id}`;
  let module: { default?: unknown };
  try {
    module = (await import(packageName)) as { default?: unknown };
  } catch (cause) {
    throw new Error(`Adapter "${id}" is not installed. Try: pnpm add ${packageName}`, { cause });
  }

  const adapter = module.default;
  if (!isAdapter(adapter)) {
    throw new Error(`Package ${packageName} does not default-export a valid adapter`);
  }
  return adapter;
}

function isAdapter(value: unknown): value is Adapter<AdapterSession> {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<Adapter<AdapterSession>>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.createSession === "function" &&
    Array.isArray(candidate.tools)
  );
}

/**
 * Lists the modules installed alongside this CLI.
 *
 * This is what makes one MCP entry serve everything: `conduit serve` with no
 * module named discovers what is installed, so adding a service is
 * `pnpm add @conduit/adapter-<id>` rather than another entry in a client's
 * configuration file.
 *
 * The scan walks up from this file looking for `node_modules/@conduit`, which
 * is where a package manager puts them — pnpm's symlinked layout included.
 */
export function discoverAdapterIds(from = dirname(fileURLToPath(import.meta.url))): string[] {
  const found = new Set<string>();
  let dir = from;

  for (;;) {
    const scope = join(dir, "node_modules", "@conduit");
    if (existsSync(scope)) {
      for (const entry of readdirSync(scope)) {
        if (entry.startsWith(ADAPTER_PREFIX)) found.add(entry.slice(ADAPTER_PREFIX.length));
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return [...found].sort();
}
