import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Activity } from "./status.js";

/**
 * Whether the first-run guide is waiting for the owner.
 *
 * Three states, and the third is the important one: `none` means no record, which
 * is every install that existed before the guide, and every one that never went
 * through first-run setup (passphrase, open mode). Nothing here ever turns `none`
 * into `pending` except a successful setup, so an existing install never sees it.
 *
 * The record is a small file in the state directory, written the way the other
 * small state files are: aside, then renamed, mode 0600. It must never break the
 * panel: an unreadable or corrupt file reads as `none` (no guide), and a failed
 * write is reported to the caller as `false`, which the setup route ignores so a
 * full disk cannot undo an account that was just created.
 */
export type GuideState = "none" | "pending" | "finished";

const VERSION = 1;

export class GuideStore {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  read(): GuideState {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      if (typeof parsed !== "object" || parsed === null) return "none";
      const record = parsed as { version?: unknown; state?: unknown };
      if (record.version !== VERSION) return "none";
      return record.state === "pending" || record.state === "finished" ? record.state : "none";
    } catch {
      // Missing, unreadable or half-written: no guide, and no failure.
      return "none";
    }
  }

  /**
   * Called once, by a setup that just created the account. A guide that was
   * finished stays finished: "for good" has to survive a second setup (the
   * owner removed `owner.json` to get back in) as much as a restart.
   */
  markPending(): boolean {
    if (this.read() === "finished") return true;
    return this.#write("pending");
  }

  /** Final: skipping and finishing both end here. Idempotent. */
  finish(): boolean {
    return this.#write("finished");
  }

  #write(state: "pending" | "finished"): boolean {
    const staging = `${this.path}.${process.pid}.tmp`;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const fd = openSync(staging, "w", 0o600);
      try {
        writeFileSync(fd, `${JSON.stringify({ version: VERSION, state })}\n`);
        // Flushed before the rename, or a power loss could leave the final name empty.
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      // `mode` is subject to the umask and ignored for a file that existed.
      chmodSync(staging, 0o600);
      renameSync(staging, this.path);
      return true;
    } catch {
      try {
        rmSync(staging, { force: true });
      } catch {
        /* Nothing more to do. */
      }
      return false;
    }
  }
}

/**
 * What the page is told about an MCP client connecting.
 *
 * `supported` is false for a server that does not report it (an older one, or
 * none has run), and then the page must not claim anything either way. When it
 * is true, the page compares `lastAt` with what it saw when the step opened: a
 * later time is a client that connected since. `client` is the client's own
 * claim about its name, so it is shown escaped and never trusted.
 */
export interface ConnectionSignal {
  readonly supported: boolean;
  readonly lastAt?: number;
  readonly client?: string;
}

/** `GET /api/guide`. Nothing else about the server travels while the guide is not pending. */
export type GuideAnswer =
  | { readonly pending: false }
  | { readonly pending: true; readonly connection: ConnectionSignal };

export function guideAnswer(state: GuideState, activity: Activity): GuideAnswer {
  if (state !== "pending") return { pending: false };
  const clients = activity.clients;
  if (clients === undefined) return { pending: true, connection: { supported: false } };
  return {
    pending: true,
    connection: {
      supported: true,
      ...(clients.lastAt === undefined ? {} : { lastAt: clients.lastAt }),
      ...(clients.lastName === undefined ? {} : { client: clients.lastName }),
    },
  };
}
