import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { link, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { uptime } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { SessionLocks } from "./options.js";

export type { BusySessionLock, HeldSessionLock, SessionLocks } from "./options.js";

export interface SessionLockOptions {
  /** Where the lock files live. Created when missing. */
  readonly dir: string;
  /** Who is asking. Injectable so two "processes" can share one test. */
  readonly pid?: number;
  /** Whether a pid is a running process. Injectable for the same reason. */
  readonly alive?: (pid: number) => boolean;
  /** When this machine booted, in epoch seconds. Injectable so a reboot can be staged. */
  readonly bootTime?: () => number;
  /**
   * When a pid's process started, as any string that is stable for that process
   * and differs for a later one that reused the pid. `undefined` when it cannot
   * be told (the process is gone, or there is no `ps`). Injectable for tests.
   */
  readonly startTime?: (pid: number) => Promise<string | undefined>;
}

/**
 * How many times one acquire looks at the lock before reporting it contended.
 * A look that finds a stale lock breaks it and looks again; three is one
 * break, one race lost to another process, and one more.
 */
const ACQUIRE_ATTEMPTS = 3;

/** Boot time is derived from the uptime, so it wobbles with the clock; a reboot is far further than this. */
const BOOT_SLACK_S = 120;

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

const execFileAsync = promisify(execFile);

/** The machine's boot time, in epoch seconds. */
export function bootTimeSeconds(): number {
  return Math.round(Date.now() / 1000 - uptime());
}

/**
 * When a process started, from `ps`, which has one-second resolution and the
 * same spelling for the same process on macOS and Linux. Absent where `ps` is.
 */
export async function processStartTime(pid: number): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("ps", ["-o", "lstart=", "-p", String(pid)], {
      env: { ...process.env, LC_ALL: "C" },
      timeout: 2_000,
    });
    const text = stdout.trim();
    return text === "" ? undefined : text;
  } catch {
    return undefined;
  }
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
 * holds `pid:nonce:bootTime:startTime`; only the nonce's owner removes it.
 *
 * Unlike the credential store's lock there is no age limit: this one is held
 * for as long as a session is open, which can be days. A pid alone cannot say
 * whether the holder is still there, because pids are reused, so a lock is
 * stale when any of these holds:
 *
 * - the pid is not running (what a crash leaves behind);
 * - it was written before the last reboot (the boot time differs);
 * - the pid is this process's but the nonce is not one it holds (it restarted
 *   and was given the same pid);
 * - the pid is running but started at a different time than the lock recorded
 *   (another process reused it). Where `ps` is missing the start time is not
 *   recorded and this last check is skipped; the first three still apply.
 *
 * Breaking one goes through a short-lived break file, so two processes that
 * find the same dead lock cannot both take it.
 */
export function createSessionLocks(options: SessionLockOptions): SessionLocks {
  const pid = options.pid ?? process.pid;
  const alive = options.alive ?? pidAlive;
  const bootTime = options.bootTime ?? bootTimeSeconds;
  const startTime = options.startTime ?? processStartTime;

  /** Whether what a lock file says no longer describes a live holder. */
  async function stale(path: string, current: string): Promise<boolean> {
    const [pidText, , bootText, ...startParts] = current.split(":");
    const holder = Number.parseInt(pidText ?? "", 10);
    if (!Number.isInteger(holder) || holder <= 0) return true;
    if (!alive(holder)) return true;
    // Absent in a lock an older version wrote: nothing to compare, so skip it.
    const booted = Number(bootText);
    if (bootText !== undefined && Number.isFinite(booted) && Math.abs(booted - bootTime()) > BOOT_SLACK_S) return true;
    // Ours, so the file is ours only if this process put it there.
    if (holder === pid) return held.get(path) !== current;
    const started = startParts.join(":");
    if (started === "") return false;
    const now = await startTime(holder);
    return now !== undefined && now !== started;
  }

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
      const nonce = randomBytes(8).toString("hex");
      // Built once per acquire, however many attempts it takes.
      let content: string | undefined;

      for (let attempt = 0; attempt < ACQUIRE_ATTEMPTS; attempt += 1) {
        content ??= `${pid}:${nonce}:${bootTime()}:${(await startTime(pid)) ?? ""}`;
        const mine = content;
        if (await create(path, mine)) {
          held.set(path, mine);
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
              // Only this handle's own entry: a newer owner of the same path has
              // its own, and the exit cleanup must still find it.
              if (held.get(path) === mine) held.delete(path);
              // Owner-only: a lock somebody else holds now is not ours to remove.
              if ((await read(path).catch(() => undefined)) === mine) await unlink(path).catch(() => undefined);
            },
          };
        }
        const current = await read(path);
        if (current === undefined) continue; // released between the two calls
        if (!(await stale(path, current))) {
          return { acquired: false, reason: "held", heldBy: Number.parseInt(current, 10) };
        }
        // Somebody else is breaking it: not a holder to name, so say so and ask again.
        if (!(await breakStale(path, current))) return { acquired: false, reason: "contended" };
      }
      return { acquired: false, reason: "contended" };
    },
  };
}
