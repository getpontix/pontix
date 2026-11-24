import { randomBytes } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { link, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SessionLocks } from "./options.js";

export type { BusySessionLock, HeldSessionLock, SessionLocks } from "./options.js";

export interface SessionLockOptions {
  /** Where the lock files live. Created when missing. */
  readonly dir: string;
  /** Who is asking. Injectable so two "processes" can share one test. */
  readonly pid?: number;
  /** Whether a pid is a running process. Injectable for the same reason. */
  readonly alive?: (pid: number) => boolean;
}

/** A breaker that has held the break file this long is presumed dead. */
const BREAK_STALE_MS = 10_000;

/** Every lock this process holds, so a process that exits without cleanup still lets go. */
const held = new Map<string, string>();
let exitHooked = false;

function releaseAllSync(): void {
  for (const [path, content] of held) {
    try {
      if (readFileSync(path, "utf8") === content) unlinkSync(path);
    } catch {
      // Already gone, or not ours any more: nothing left to release.
    }
  }
  held.clear();
}

/** Whether a pid is running. EPERM means it exists and is somebody else's. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Cross-process locks, as files.
 *
 * Taken by writing the whole file aside and hard-linking it into place, so a
 * lock is never visible half written and exactly one process wins. The file
 * holds `pid:nonce`; only the nonce's owner removes it.
 *
 * Unlike the credential store's lock there is no age limit: this one is held
 * for as long as a session is open, which can be days. It is stale only when
 * its pid is no longer a running process, which is what a crash leaves behind.
 * Breaking one goes through a short-lived break file, so two processes that
 * find the same dead lock cannot both take it.
 */
export function createSessionLocks(options: SessionLockOptions): SessionLocks {
  const pid = options.pid ?? process.pid;
  const alive = options.alive ?? pidAlive;

  async function create(path: string, content: string): Promise<boolean> {
    const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(temp, content, { flag: "wx", mode: 0o600 });
    try {
      await link(temp, path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    } finally {
      await unlink(temp).catch(() => undefined);
    }
  }

  async function read(path: string): Promise<string | undefined> {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  /** Removes `path` if it still holds `stale`. False when somebody else is already breaking it. */
  async function breakStale(path: string, stale: string): Promise<boolean> {
    const guard = `${path}.break`;
    if (!(await create(guard, `${pid}:${randomBytes(4).toString("hex")}`))) {
      // A breaker that died mid-way would block everyone; one that is merely
      // slow finishes in milliseconds.
      const age = await stat(guard).then((s) => Date.now() - s.mtimeMs, () => 0);
      if (age > BREAK_STALE_MS) await unlink(guard).catch(() => undefined);
      return false;
    }
    try {
      if ((await read(path)) === stale) await unlink(path).catch(() => undefined);
      return true;
    } finally {
      await unlink(guard).catch(() => undefined);
    }
  }

  return {
    pid,
    async tryAcquire(key) {
      await mkdir(options.dir, { recursive: true, mode: 0o700 });
      const path = join(options.dir, `${key}.lock`);
      const content = `${pid}:${randomBytes(8).toString("hex")}`;

      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (await create(path, content)) {
          held.set(path, content);
          if (!exitHooked) {
            exitHooked = true;
            process.on("exit", releaseAllSync);
          }
          let done = false;
          return {
            acquired: true,
            async release() {
              if (done) return;
              done = true;
              held.delete(path);
              // Owner-only: a lock somebody else holds now is not ours to remove.
              if ((await read(path).catch(() => undefined)) === content) await unlink(path).catch(() => undefined);
            },
          };
        }
        const current = await read(path);
        if (current === undefined) continue; // released between the two calls
        const holder = Number.parseInt(current.split(":")[0] ?? "", 10);
        if (Number.isInteger(holder) && holder > 0 && alive(holder)) return { acquired: false, heldBy: holder };
        if (!(await breakStale(path, current))) return { acquired: false, heldBy: Number.isInteger(holder) ? holder : 0 };
      }
      return { acquired: false, heldBy: 0 };
    },
  };
}
