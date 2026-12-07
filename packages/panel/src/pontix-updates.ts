/**
 * Whether a newer Pontix (any package of this repository) has been released.
 *
 * The image and the checkout are built from every package at once, so "which
 * Pontix am I" is the whole `.release-please-manifest.json` the build was made
 * from, and "what is new" is the GitHub releases of those packages. This is
 * deliberately narrow, like the npm check beside it:
 *
 * - only `api.github.com`, only one GET of the public releases list of this
 *   repository, nothing sent but a generic user agent;
 * - the answer is data the page renders as text: counts and sizes are bounded
 *   here, and nothing in a response is used to build another request;
 * - failure of any kind answers "unknown", never an error.
 *
 * Runs server-side so the page keeps `connect-src 'self'`.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compareVersions } from "./updates.js";

const RELEASES_URL = "https://api.github.com/repos/getpontix/pontix/releases?per_page=100";
const REPOSITORY_PREFIX = "https://github.com/getpontix/pontix/";
const TIMEOUT_MS = 3_000;
const HIT_TTL_MS = 15 * 60 * 1000;
const MISS_TTL_MS = 5 * 60 * 1000;
/** A releases page is far smaller than this; more is not something to parse. */
const MAX_RESPONSE_CHARS = 2_000_000;
const MAX_RELEASES = 20;
const MAX_NOTES_CHARS = 8 * 1024;
/** `@pontix/panel@0.5.0`: a plain release of a package, nothing else. */
const TAG = /^(@pontix\/[a-z][a-z0-9-]*)@(\d+\.\d+\.\d+)$/;

/** One release newer than what is installed. */
export interface PontixRelease {
  readonly package: string;
  readonly version: string;
  /** A github.com address under this repository, or null. */
  readonly url: string | null;
  readonly publishedAt: string | null;
  /** The release body as plain text, bounded. The page must render it as text. */
  readonly notes: string;
}

/** `GET /api/pontix-update`. */
export interface PontixUpdateAnswer {
  /** False when the operator turned the check off: no request was made. */
  readonly enabled: boolean;
  /** Which update steps apply: a container image, or a source checkout. */
  readonly install: "docker" | "source";
  /** `unknown`: the installed or the latest versions could not be learned. */
  readonly state: "unknown" | "current" | "available";
  /** Identifies what is on offer, so the page can remember a dismissal. */
  readonly key: string | null;
  /** Releases newer than installed, newest first. Empty unless `available`. */
  readonly releases: readonly PontixRelease[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A manifest key (`packages/panel`, `adapters/duin`) as its npm package name. */
export function packageOfDirectory(directory: string): string | null {
  const match = /^(packages|adapters)\/([a-z][a-z0-9-]*)$/.exec(directory);
  if (match === null) return null;
  return match[1] === "adapters" ? `@pontix/adapter-${match[2]}` : `@pontix/${match[2]}`;
}

/**
 * Where the build's manifest lives: the repository root, which is `/app` in the
 * image and the checkout otherwise. Three levels above `packages/panel/dist`
 * (or `src`) in both.
 */
export function defaultManifestPath(): string {
  return fileURLToPath(new URL("../../../.release-please-manifest.json", import.meta.url));
}

/** Package name to installed version, or null when the manifest is missing or unreadable. */
export function readInstalledVersions(path: string): Record<string, string> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isRecord(parsed)) return null;
    const versions: Record<string, string> = {};
    for (const [directory, version] of Object.entries(parsed)) {
      const name = packageOfDirectory(directory);
      if (name !== null && typeof version === "string" && compareVersions(version, version) !== null) {
        versions[name] = version;
      }
    }
    return Object.keys(versions).length === 0 ? null : versions;
  } catch {
    return null;
  }
}

/**
 * release-please's "Dependencies" section (a heading and its nested list of
 * "bumped to" lines) is noise for an operator: drop it, heading through the
 * next heading or the end.
 */
export function withoutDependencies(text: string): string {
  const kept: string[] = [];
  let skipping = false;
  for (const line of text.split("\n")) {
    if (/^#{1,6}\s+/.test(line)) skipping = /^#{1,6}\s+dependencies\s*$/i.test(line);
    if (!skipping) kept.push(line);
  }
  return kept.join("\n");
}

/** The release body made safe to keep: text only, no control characters, bounded. */
function boundedNotes(body: unknown): string {
  if (typeof body !== "string") return "";
  // eslint-disable-next-line no-control-regex
  const cleaned = body.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "");
  const text = withoutDependencies(cleaned).trim();
  return text.length > MAX_NOTES_CHARS ? `${text.slice(0, MAX_NOTES_CHARS)}…` : text;
}

function repositoryUrl(value: unknown): string | null {
  return typeof value === "string" && value.startsWith(REPOSITORY_PREFIX) && value.length <= 300 ? value : null;
}

/** The published releases of this repository, keeping only well-formed ones. */
function parseReleases(payload: unknown): PontixRelease[] | null {
  if (!Array.isArray(payload)) return null;
  const found: PontixRelease[] = [];
  for (const entry of payload) {
    if (!isRecord(entry) || entry["draft"] !== false || entry["prerelease"] !== false) continue;
    const tag = typeof entry["tag_name"] === "string" ? TAG.exec(entry["tag_name"]) : null;
    if (tag === null) continue;
    const published = entry["published_at"];
    found.push({
      package: tag[1] as string,
      version: tag[2] as string,
      url: repositoryUrl(entry["html_url"]),
      publishedAt: typeof published === "string" && published.length <= 40 ? published : null,
      notes: boundedNotes(entry["body"]),
    });
  }
  return found;
}

export interface ReleaseCheckerOptions {
  /** Defaults to the global `fetch`. Injected by tests so none touches a network. */
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  readonly url?: string;
}

export class ReleaseChecker {
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #timeoutMs: number;
  readonly #url: string;
  #remembered: { readonly releases: readonly PontixRelease[] | null; readonly expires: number } | undefined;
  #inFlight: Promise<readonly PontixRelease[] | null> | undefined;

  constructor(options: ReleaseCheckerOptions = {}) {
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#now = options.now ?? Date.now;
    this.#timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    this.#url = options.url ?? RELEASES_URL;
  }

  /** The published releases, or null when they could not be learned. Never rejects. */
  async releases(): Promise<readonly PontixRelease[] | null> {
    if (this.#remembered !== undefined && this.#remembered.expires > this.#now()) {
      return this.#remembered.releases;
    }
    if (this.#inFlight !== undefined) return this.#inFlight;

    const request = this.#ask().then((releases) => {
      this.#remembered = { releases, expires: this.#now() + (releases === null ? MISS_TTL_MS : HIT_TTL_MS) };
      return releases;
    });
    this.#inFlight = request;
    try {
      return await request;
    } finally {
      this.#inFlight = undefined;
    }
  }

  async #ask(): Promise<readonly PontixRelease[] | null> {
    try {
      const response = await this.#fetch(this.#url, {
        headers: { accept: "application/vnd.github+json", "user-agent": "pontix-panel" },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (!response.ok) return null;
      const text = await response.text();
      if (text.length > MAX_RESPONSE_CHARS) return null;
      return parseReleases(JSON.parse(text));
    } catch {
      return null;
    }
  }
}

/** Compares what is installed with what was released. */
export async function checkPontixUpdate(options: {
  readonly checker: ReleaseChecker | null;
  readonly installed: Readonly<Record<string, string>> | null;
  readonly container: boolean;
}): Promise<PontixUpdateAnswer> {
  const install = options.container ? "docker" : "source";
  const answer = (state: PontixUpdateAnswer["state"], releases: readonly PontixRelease[] = []): PontixUpdateAnswer => {
    // What identifies the offer is the newest version per package.
    const newest = new Map<string, string>();
    for (const release of releases) {
      const known = newest.get(release.package);
      if (known === undefined || (compareVersions(release.version, known) ?? 0) > 0) {
        newest.set(release.package, release.version);
      }
    }
    const key = newest.size === 0 ? null : [...newest].sort().map(([name, version]) => `${name}@${version}`).join(",");
    return { enabled: true, install, state, key, releases };
  };

  if (options.checker === null) return { enabled: false, install, state: "unknown", key: null, releases: [] };
  if (options.installed === null) return answer("unknown");
  const published = await options.checker.releases();
  if (published === null) return answer("unknown");

  const newer = published
    .filter((release) => {
      const installed = options.installed?.[release.package];
      return installed !== undefined && (compareVersions(installed, release.version) ?? 0) < 0;
    })
    .sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "") || (compareVersions(b.version, a.version) ?? 0))
    .slice(0, MAX_RELEASES);
  return newer.length === 0 ? answer("current") : answer("available", newer);
}
