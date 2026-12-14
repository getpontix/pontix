import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serverDir } from "./install.js";

/**
 * What the hub remembers about a server between runs: the names of its tools
 * last seen read-only, so one that lost its hint while Pontix was down is still
 * noticed. Tool names only, nothing else, in `<root>/<serverId>/state.json`.
 */
export interface ReadOnlyMemory {
  /** Never throws: a missing or corrupt file is an empty memory. */
  load(serverId: string): readonly string[];
  /** Throws on a failed write; the caller says so and carries on. */
  save(serverId: string, names: readonly string[]): void;
}

const FILE = "state.json";

export function fileReadOnlyMemory(rootDir: string): ReadOnlyMemory {
  return {
    load: (serverId) => {
      try {
        const parsed: unknown = JSON.parse(readFileSync(join(serverDir(rootDir, serverId), FILE), "utf8"));
        const names = typeof parsed === "object" && parsed !== null ? (parsed as { readOnlyTools?: unknown }).readOnlyTools : undefined;
        return Array.isArray(names) ? names.filter((name): name is string => typeof name === "string") : [];
      } catch {
        return [];
      }
    },
    save: (serverId, names) => {
      const dir = serverDir(rootDir, serverId);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      // Written aside and renamed, so a reader never sees half a file.
      const staging = join(dir, `.${process.pid}.state.tmp`);
      writeFileSync(staging, `${JSON.stringify({ readOnlyTools: [...names].sort() })}\n`, { mode: 0o600 });
      renameSync(staging, join(dir, FILE));
    },
  };
}
