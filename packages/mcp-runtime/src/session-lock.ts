import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { link, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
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
  /**
   * Which boot of the machine this is: any string that is the same for every
   * process of one boot and differs after a reboot, or `undefined` when the
   * kernel does not say. Injectable so a reboot can be staged.
   */
  readonly bootId?: () => Promise<string | undefined>;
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

let bootIdRead: Promise<string | undefined> | undefined;

/**
 * The kernel's own identity for this boot, read once per process.
 *
 * Not derived from the wall clock (`Date.now() - uptime`) or from macOS's
 * `kern.boottime`, both of which move when the calendar clock is stepped, and a
 * step would make every live lock look like it came from another boot. macOS
 * gives a per-boot UUID in `kern.bootsessionuuid`, Linux one in `boot_id`. Where neither can be read (Windows, a sandbox) it
 * is `undefined` and the reboot check is skipped; the pid and start-time checks
 * still apply.
 */
export function kernelBootId(): Promise<string | undefined> {
  bootIdRead ??= (async () => {
    try {
      if (process.platform === "darwin") {
        const { stdout } = await execFileAsync("sysctl", ["-n", "kern.bootsessionuuid"], { timeout: 2_000 });
        const id = stdout.trim();
        return id === "" ? undefined : id;
      }
      if (process.platform === "linux") {
        const id = (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim();
        return id === "" ? undefined : id;
      }
    } catch {
      // Unreadable: no boot identity.
    }
    return undefined;
  })();
  return bootIdRead;
}

/**
 * When a process started, from `ps`, which has one-second resolution and the
 * same spelling for the same process on macOS and Linux. Absent where `ps` is.
 */
export async function processStartTime(pid: number): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("ps", ["-o", "lstart=", "-p", String(pid)], {
      // The same zone and locale for every process, or one renders the string another wrote differently.
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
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

/** What a lock file says, split once for everyone who reads it. */
interface LockContent {
  readonly pid: number;
  readonly nonce: string;
  /** Absent in a lock an older version wrote. */
  readonly bootId: string | undefined;
  readonly startTime: string;
}

function parseLock(text: string): LockContent | undefined {
  const [pidText, nonce, bootId, ...start] = text.split(":");
  const pid = Number.parseInt(pidText ?? "", 10);
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  return { pid, nonce: nonce ?? "", bootId: bootId === undefined || bootId === "" ? undefined : bootId, startTime: start.join(":") };
}

/**
 * Cross-process locks, as files.
 *
 * Taken by writing the whole file aside and hard-linking it into place, so a
 * lock is never visible half written and exactly one process wins. The file
 * holds `pid:nonce:bootId:startTime`; only the nonce's owner removes it.
 *
 * Unlike the credential store's lock there is no age limit: this one is held
 * for as long as a session is open, which can be days. A pid alone cannot say
 * whether the holder is still there, because pids are reused, so a lock is
 * stale when any of these holds:
 *
 * - the pid is not running (what a crash leaves behind);
 * - the pid is this process's but the nonce is not one it holds (it restarted
 *   and was given the same pid). A lock that names this process and a nonce it
 *   does hold is never stale;
 * - it was written in an earlier boot (the kernel's boot identity differs, not
 *   a clock reading, so stepping the clock cannot cause it);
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
  const bootId = options.bootId ?? kernelBootId;
  const startTime = options.startTime ?? processStartTime;

  /** Whether what a lock file says no longer describes a live holder. */
  async function stale(path: string, lock: LockContent, current: string): Promise<boolean> {
    if (!alive(lock.pid)) return true;
    // Ours: the file is ours only if this process put it there. Decided before
    // anything that reads the machine, so our own live lock is never judged stale.
    if (lock.pid === pid) return held.get(path) !== current;
    if (lock.bootId !== undefined) {
      const now = await bootId();
      if (now !== undefined && now !== lock.bootId) return true;
    }
    if (lock.startTime === "") return false;
    const now = await startTime(lock.pid);
    return now !== undefined && now !== lock.startTime;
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
        content ??= `${pid}:${nonce}:${(await bootId()) ?? ""}:${(await startTime(pid)) ?? ""}`;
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
        const lock = parseLock(current);
        // Unparseable counts as stale: nobody can be named, and nothing live wrote it.
        if (lock !== undefined && !(await stale(path, lock, current))) {
          return { acquired: false, reason: "held", heldBy: lock.pid };
        }
        // Somebody else is breaking it: not a holder to name, so say so and ask again.
        if (!(await breakStale(path, current))) return { acquired: false, reason: "contended" };
      }
      return { acquired: false, reason: "contended" };
    },
  };
}
