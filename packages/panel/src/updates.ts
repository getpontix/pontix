/**
 * Whether a newer version of an installed connector is on npm.
 *
 * The one place the panel talks to the network, and it is deliberately narrow:
 *
 * - only packages named `@pontix/adapter-<id>` are ever asked about, so a
 *   module list cannot make the panel fetch an arbitrary name;
 * - only `registry.npmjs.org` and only GETs: the abbreviated metadata document
 *   for an update check, and, for the live catalog, the scope search and each
 *   official package's `latest` manifest. Nothing in a response is ever used to
 *   build another request, and no name outside `OFFICIAL_PACKAGE` is asked for;
 * - failure of any kind answers "unknown", never an error, so an offline host
 *   still lists its modules.
 *
 * Runs server-side because the page's policy is `connect-src 'self'`: the
 * browser never calls npm, and the operator's IP is the only one the registry
 * sees.
 */

import { readBrowserOrigins } from "@pontix/core";
import { ID } from "./config.js";
import { readDescriptions } from "./descriptions.js";
import { isFetchableIconUrl } from "./icon-fetch.js";

/** An official connector package, and nothing else. */
export const OFFICIAL_PACKAGE = /^@pontix\/adapter-[a-z][a-z0-9-]{0,39}$/;

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** The public npm registry, the default for every request the panel makes. */
export const REGISTRY = "https://registry.npmjs.org";
const TIMEOUT_MS = 3_000;
const HIT_TTL_MS = 60 * 60 * 1000;
const MISS_TTL_MS = 5 * 60 * 1000;
/** Manifest reads in flight at once while listing: polite to the registry, still quick. */
const LISTING_CONCURRENCY = 6;
/** More than this many official connectors is not a catalog the panel can show well. */
const LISTING_LIMIT = 100;
const SCOPE_PREFIX = "@pontix/adapter-";
/** Every official adapter declares it in `keywords`; the template does too. */
const SEARCH_KEYWORD = "pontix-adapter";
/** npm's largest search page. */
const SEARCH_PAGE = 250;
/** Hits read at most, across pages. */
const SEARCH_MAX = 1000;
const MAX_DESCRIPTION = 300;
const MAX_DISPLAY_NAME = 60;
/** The shape of a category slug; whether the panel knows it is the page's business. */
const CATEGORY = /^[a-z][a-z0-9-]{0,29}$/;

/** One official connector as the registry lists it. */
export interface OfficialConnector {
  /** The package name without its prefix: `wallapop` for `@pontix/adapter-wallapop`. */
  readonly id: string;
  readonly package: string;
  /** The registry's `latest` release, validated as a release. */
  readonly version: string;
  readonly description: string;
  /** From the manifest's optional `pontix` field; absent when missing or malformed. */
  readonly displayName?: string;
  readonly category?: string;
  /** `pontix.icon`: where the service's own icon lives, when it is a URL the panel may fetch. */
  readonly icon?: string;
  /** `pontix.browserOrigins`: where the icon may be fetched through the real browser, when the site refuses a plain request. */
  readonly browserOrigins?: readonly string[];
  /** `pontix.descriptions`: one short sentence per locale, which is what a tile shows. */
  readonly descriptions?: Readonly<Record<string, string>>;
}

/** `latest` when it is a release, else null: a prerelease under `latest` is a publishing slip. */
function releaseOrNull(latest: unknown): string | null {
  if (typeof latest !== "string") return null;
  const match = SEMVER.exec(latest);
  return match === null || match[4] !== undefined ? null : latest;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What the page needs to know about one module. */
export interface ModuleUpdate {
  /** The registry's `latest` release, or null when it could not be learned. */
  readonly latest: string | null;
  readonly updateAvailable: boolean;
  /** For an npm install with an update: the command the Update button would run. */
  readonly command?: string;
  /** For an npm install the panel will not update itself (yarn): what to do instead. */
  readonly manual?: string;
  /**
   * In a container with module updates on: the Update button installs the
   * newer verified release into the module layer and applies it live. Set
   * instead of `command`, which names a package-manager run that never happens.
   */
  readonly layer?: true;
}

/** `GET /api/updates`. */
export interface UpdatesAnswer {
  /** False when the operator turned the check off: no request was made. */
  readonly enabled: boolean;
  /** Whether the panel runs in a container, where updating means rebuilding. */
  readonly container: boolean;
  /**
   * Whether this panel installs connector updates in place (and rolls them
   * back): a container with the module layer on. Independent of `enabled`,
   * because a rollback needs no registry request.
   */
  readonly moduleUpdates: boolean;
  readonly updates: Readonly<Record<string, ModuleUpdate>>;
}

/** Whether `version` is semver, the only shape allowed anywhere near an argv. */
export function isRelease(version: string): boolean {
  return SEMVER.test(version);
}

/**
 * `a` against `b` by semver precedence: negative when `a` is lower. A release
 * outranks any prerelease of the same version, so `1.0.0-rc.1` is below `1.0.0`
 * and `0.0.0-stage` is below everything released. Returns null for input that is
 * not semver at all.
 */
export function compareVersions(a: string, b: string): number | null {
  const left = SEMVER.exec(a);
  const right = SEMVER.exec(b);
  if (left === null || right === null) return null;

  for (let index = 1; index <= 3; index += 1) {
    const difference = Number(left[index]) - Number(right[index]);
    if (difference !== 0) return difference;
  }

  const leftPre = left[4];
  const rightPre = right[4];
  if (leftPre === undefined && rightPre === undefined) return 0;
  if (leftPre === undefined) return 1;
  if (rightPre === undefined) return -1;

  const leftIds = leftPre.split(".");
  const rightIds = rightPre.split(".");
  for (let index = 0; index < Math.max(leftIds.length, rightIds.length); index += 1) {
    const x = leftIds[index];
    const y = rightIds[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) return Number(x) - Number(y);
    if (xNumeric) return -1;
    if (yNumeric) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export interface UpdateCheckerOptions {
  /** Defaults to the global `fetch`. Injected by tests so none touches a network. */
  readonly fetch?: typeof fetch;
  /** Defaults to `Date.now`. */
  readonly now?: () => number;
  readonly timeoutMs?: number;
  readonly registry?: string;
}

interface Remembered {
  readonly latest: string | null;
  readonly expires: number;
}

interface RememberedListing {
  readonly connectors: readonly OfficialConnector[] | null;
  readonly expires: number;
}

export class UpdateChecker {
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #timeoutMs: number;
  readonly #registry: string;
  readonly #remembered = new Map<string, Remembered>();
  /** One request per package at a time, however many callers ask. */
  readonly #inFlight = new Map<string, Promise<string | null>>();
  #listing: RememberedListing | undefined;
  #listingInFlight: Promise<readonly OfficialConnector[] | null> | undefined;

  constructor(options: UpdateCheckerOptions = {}) {
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#now = options.now ?? Date.now;
    this.#timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    this.#registry = options.registry ?? REGISTRY;
  }

  /**
   * The registry's `latest` release of an official package, or null. Never
   * rejects, and never asks about a name that is not an official connector.
   */
  async latest(packageName: string): Promise<string | null> {
    if (!OFFICIAL_PACKAGE.test(packageName)) return null;

    const known = this.#remembered.get(packageName);
    if (known !== undefined && known.expires > this.#now()) return known.latest;

    const pending = this.#inFlight.get(packageName);
    if (pending !== undefined) return pending;

    const request = this.#ask(packageName).then((latest) => {
      this.#remembered.set(packageName, {
        latest,
        expires: this.#now() + (latest === null ? MISS_TTL_MS : HIT_TTL_MS),
      });
      return latest;
    });
    this.#inFlight.set(packageName, request);
    try {
      return await request;
    } finally {
      this.#inFlight.delete(packageName);
    }
  }

  /**
   * The official connectors published on npm, or null when that could not be
   * learned. Never rejects: null is "unknown", and the caller falls back to
   * the catalog it ships with.
   *
   * Only names `OFFICIAL_PACKAGE` accepts survive the search, so whatever else
   * lives under the scope (the CLI, core) or imitates it never reaches the
   * page. The versions learned here also answer later `latest()` calls, since
   * they come from the same `latest` manifest.
   */
  async listOfficial(): Promise<readonly OfficialConnector[] | null> {
    if (this.#listing !== undefined && this.#listing.expires > this.#now()) {
      return this.#listing.connectors;
    }
    if (this.#listingInFlight !== undefined) return this.#listingInFlight;

    const request = this.#list().then((connectors) => {
      this.#listing = {
        connectors,
        expires: this.#now() + (connectors === null ? MISS_TTL_MS : HIT_TTL_MS),
      };
      return connectors;
    });
    this.#listingInFlight = request;
    try {
      return await request;
    } finally {
      this.#listingInFlight = undefined;
    }
  }

  /**
   * The registry's abbreviated manifest of an official package: every version
   * with its `peerDependencies`, or null. Never rejects.
   */
  async versions(packageName: string): Promise<Readonly<Record<string, { readonly peerDependencies?: unknown }>> | null> {
    if (!OFFICIAL_PACKAGE.test(packageName)) return null;
    try {
      const body = await this.#get(`${this.#registry}/${packageName.replace("/", "%2f")}`, "application/vnd.npm.install-v1+json");
      const versions = isRecord(body) ? body["versions"] : undefined;
      return isRecord(versions) ? (versions as Record<string, { peerDependencies?: unknown }>) : null;
    } catch {
      return null;
    }
  }

  /** Drops what is remembered about a package, e.g. after it was updated. */
  forget(packageName: string): void {
    this.#remembered.delete(packageName);
  }

  async #ask(packageName: string): Promise<string | null> {
    try {
      // `@pontix/adapter-x` travels as `@pontix%2fadapter-x`: the registry reads
      // the slash of a scoped name as a path separator unless it is encoded.
      const url = `${this.#registry}/${packageName.replace("/", "%2f")}`;
      const response = await this.#fetch(url, {
        headers: { accept: "application/vnd.npm.install-v1+json" },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (!response.ok) return null;

      const body = (await response.json()) as { "dist-tags"?: { latest?: unknown } };
      const latest = body["dist-tags"]?.latest;
      if (typeof latest !== "string") return null;

      // Offering a prerelease would swap a working connector for a stage build.
      return releaseOrNull(latest);
    } catch {
      return null;
    }
  }

  async #get(url: string, accept: string): Promise<unknown> {
    const response = await this.#fetch(url, {
      headers: { accept },
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    if (!response.ok) throw new Error(`registry answered ${response.status}`);
    return response.json();
  }

  async #list(): Promise<readonly OfficialConnector[] | null> {
    try {
      // By keyword, not `scope:pontix`: on 2026-12-08 npm's search answered
      // nothing for the scope while `keywords:pontix-adapter` found every
      // official adapter. The keyword only narrows the search; anyone can add
      // it, so the OFFICIAL_PACKAGE check below stays what makes one official.
      // Paged: the keyword is open, so other people's packages could fill a
      // single page and push official ones out of it. A page that cannot be
      // read makes the whole answer unknown rather than a partial catalog
      // shown as complete. Past SEARCH_MAX hits the listing may be partial;
      // that many packages carrying our keyword is not a registry we expect.
      const objects: unknown[] = [];
      for (let from = 0; from < SEARCH_MAX; from += SEARCH_PAGE) {
        const search = await this.#get(
          `${this.#registry}/-/v1/search?text=keywords:${SEARCH_KEYWORD}&size=${SEARCH_PAGE}&from=${from}`,
          "application/json",
        );
        const page = isRecord(search) && Array.isArray(search["objects"]) ? search["objects"] : null;
        if (page === null) return null;
        objects.push(...page);
        if (page.length < SEARCH_PAGE) break;
      }

      const names = new Set<string>();
      for (const object of objects) {
        const name = isRecord(object) && isRecord(object["package"]) ? object["package"]["name"] : undefined;
        if (typeof name === "string" && OFFICIAL_PACKAGE.test(name) && ID.test(name.slice(SCOPE_PREFIX.length))) {
          names.add(name);
        }
      }
      // Official adapters exist, so a search that finds none of them is the
      // index failing (empty, or only other people's packages carrying the
      // keyword), never an empty scope: say "unknown" so the bundled catalog
      // stays on screen instead of an empty live one.
      if (names.size === 0) return null;
      const wanted = [...names].sort().slice(0, LISTING_LIMIT);

      const found: (OfficialConnector | null)[] = new Array<OfficialConnector | null>(wanted.length).fill(null);
      let next = 0;
      const worker = async (): Promise<void> => {
        while (next < wanted.length) {
          const index = next;
          next += 1;
          found[index] = await this.#manifest(wanted[index] as string);
        }
      };
      await Promise.all(Array.from({ length: Math.min(LISTING_CONCURRENCY, wanted.length) }, worker));

      const connectors = found.filter((entry) => entry !== null);
      // Matches but not one readable manifest is the registry failing, not an
      // empty scope: say "unknown" so the bundled catalog stays on screen.
      if (wanted.length > 0 && connectors.length === 0) return null;

      for (const connector of connectors) {
        this.#remembered.set(connector.package, {
          latest: connector.version,
          expires: this.#now() + HIT_TTL_MS,
        });
      }
      return connectors;
    } catch {
      return null;
    }
  }

  /** One connector from its `latest` manifest, or null when it cannot be trusted. */
  async #manifest(packageName: string): Promise<OfficialConnector | null> {
    try {
      const body = await this.#get(
        `${this.#registry}/${packageName.replace("/", "%2f")}/latest`,
        "application/json",
      );
      if (!isRecord(body) || body["name"] !== packageName) return null;
      const version = releaseOrNull(body["version"]);
      if (version === null) return null;

      const description =
        typeof body["description"] === "string" ? body["description"].slice(0, MAX_DESCRIPTION) : "";
      // Metadata is the author's own words and optional: a malformed field is
      // left out, never a reason to hide a connector that installs fine.
      const meta = isRecord(body["pontix"]) ? body["pontix"] : {};
      const displayName =
        typeof meta["displayName"] === "string" &&
        meta["displayName"].trim() !== "" &&
        meta["displayName"].length <= MAX_DISPLAY_NAME &&
        // eslint-disable-next-line no-control-regex
        !/[\u0000-\u001f\u007f]/.test(meta["displayName"])
          ? meta["displayName"]
          : undefined;
      const category =
        typeof meta["category"] === "string" && CATEGORY.test(meta["category"]) ? meta["category"] : undefined;

      const icon = isFetchableIconUrl(meta["icon"]) ? meta["icon"] : undefined;
      const browserOrigins = readBrowserOrigins(meta["browserOrigins"]);
      const descriptions = readDescriptions(meta["descriptions"]);

      return {
        id: packageName.slice(SCOPE_PREFIX.length),
        package: packageName,
        version,
        description,
        ...(displayName === undefined ? {} : { displayName }),
        ...(category === undefined ? {} : { category }),
        ...(icon === undefined ? {} : { icon }),
        ...(browserOrigins === undefined ? {} : { browserOrigins }),
        ...(descriptions === undefined ? {} : { descriptions }),
      };
    } catch {
      return null;
    }
  }
}

/** What `listModules` hands over for each module; the rest is not needed here. */
export interface Versioned {
  readonly id: string;
  readonly package?: string;
  readonly version?: string | null;
}

/**
 * Asks about every official module at once, so the slowest registry call, not
 * their sum, bounds the wait.
 */
export async function checkUpdates(
  modules: readonly Versioned[],
  checker: UpdateChecker,
): Promise<Record<string, ModuleUpdate>> {
  const entries = await Promise.all(
    modules.map(async (module): Promise<[string, ModuleUpdate] | undefined> => {
      if (module.package === undefined || !OFFICIAL_PACKAGE.test(module.package)) return undefined;
      const latest = await checker.latest(module.package);
      const installed = module.version ?? null;
      const order = latest === null || installed === null ? null : compareVersions(installed, latest);
      return [module.id, { latest, updateAvailable: order !== null && order < 0 }];
    }),
  );
  return Object.fromEntries(entries.filter((entry) => entry !== undefined));
}
