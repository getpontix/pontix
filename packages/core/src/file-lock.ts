import { randomBytes } from "node:crypto";
import { closeSync, linkSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { hostname } from "node:os";

/**
 * An exclusive lock between processes on one file, for a change that reads and
 * then writes it (`api-tokens.json` is changed by the CLI and by the panel at
 * once). A lock file made with `wx`, which only one process can do, held for the
 * few milliseconds of the change.
 *
 * Synchronous on purpose: the callers are synchronous read-modify-write steps,
 * and the wait is bounded, so a lock nobody will ever release becomes an error
 * and not a hang. This module imports nothing of the project, so a test can run
 * it in real processes.
 */

export interface FileLockOptions {
  /** How long to wait for another process to let go. 5 s. */
  readonly waitMs?: number;
  /** A lock older than this is presumed left behind. 30 s: a change takes milliseconds. */
  readonly staleMs?: number;
  /** How often to look again while waiting. 20 ms. */
  readonly pollMs?: number;
  /** Whether a pid on this machine is running. For a test. */
  readonly alive?: (pid: number) => boolean;
}

/** The lock stayed taken for the whole wait. Nothing was changed. */
export class FileLockTimeoutError extends Error {
  constructor(lockPath: string, waitedMs: number) {
    super(
      `${lockPath} is held by another process (waited ${waitedMs} ms), so nothing was changed. ` +
        "Try again; if no Pontix process is running, remove that file.",
    );
    this.name = "FileLockTimeoutError";
  }
}

/** Runs `run` while holding `lockPath`. The lock is let go when it returns or throws. */
export function withFileLock<T>(lockPath: string, run: () => T, options: FileLockOptions = {}): T {
  const waitMs = options.waitMs ?? 5_000;
  const staleMs = options.staleMs ?? 30_000;
  const pollMs = options.pollMs ?? 20;
  const alive = options.alive ?? pidAlive;
  // Who holds it, written into the file so only the holder removes it, and so a
  // later process can tell a lock whose holder is gone from one that is busy.
  const owner = `${process.pid}@${hostname()}:${randomBytes(6).toString("hex")}`;
  const deadline = Date.now() + waitMs;

  for (;;) {
    if (tryCreate(lockPath, owner)) break;
    const gone = breakIfStale(lockPath, staleMs, alive);
    // Asked on every turn, also after a lock that looked gone: whatever keeps
    // the file from being made, the wait is bounded.
    if (Date.now() >= deadline) throw new FileLockTimeoutError(lockPath, waitMs);
    if (gone) continue;
    sleep(pollMs);
  }
  try {
    return run();
  } finally {
    // Not ours any more (broken as stale while we were slow): leave it to its holder.
    if (readOrUndefined(lockPath) === owner) unlinkQuietly(lockPath);
  }
}

function tryCreate(lockPath: string, owner: string): boolean {
  let fd: number;
  try {
    fd = openSync(lockPath, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  try {
    writeSync(fd, owner);
  } finally {
    closeSync(fd);
  }
  return true;
}

/**
 * Removes a lock whose holder is gone: a process of this machine that is not
 * running, or any lock past `staleMs` (also what an empty file left by a crash
 * between creating and writing is judged by). True when the lock is gone and
 * the caller should try to take it.
 *
 * Moved aside and checked before it is deleted: two processes can both judge the
 * same lock stale, and a plain delete in the second would remove the lock the
 * first had just taken. A rename moves one file, so the second one finds out
 * what it moved and puts it back.
 */
function breakIfStale(lockPath: string, staleMs: number, alive: (pid: number) => boolean): boolean {
  const info = statOrUndefined(lockPath);
  if (info === undefined) return true;
  // Not readable is not gone: a lock another user left (root beside the panel's
  // user) is there, its holder unknown, and only its age can say it is stale.
  const content = readOrUndefined(lockPath);
  const holder = content === undefined ? null : /^(\d+)@(.*):[0-9a-f]+$/.exec(content);
  const goneHolder = holder !== null && holder[2] === hostname() && !alive(Number(holder[1]));
  if (!goneHolder && Date.now() - info.mtimeMs <= staleMs) return false;

  const aside = `${lockPath}.break.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    renameSync(lockPath, aside);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
  if (readOrUndefined(aside) === content && statOrUndefined(aside)?.ino === info.ino) {
    unlinkQuietly(aside);
    return true;
  }
  // A live lock, taken between the look and the move: give it back.
  try {
    linkSync(aside, lockPath);
  } catch {
    // Someone took the lock in the meantime; the moved one was already stale to its holder.
  }
  unlinkQuietly(aside);
  return false;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists and is somebody else's.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readOrUndefined(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function statOrUndefined(path: string): { readonly mtimeMs: number; readonly ino: number } | undefined {
  try {
    return statSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function unlinkQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
