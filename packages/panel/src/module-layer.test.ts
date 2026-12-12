import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CERTIFICATE_IDENTITY,
  currentPlatform,
  LayerRefusal,
  ModuleLayer,
  moduleLayerDir,
  moduleUpdatesEnabled,
  readPackageTarball,
  satisfiesRange,
  sigstoreVerifier,
  type ModuleLayerOptions,
  type ProvenanceVerifier,
  type RefusalCode,
} from "./module-layer.js";

const REGISTRY = "https://registry.test";
const fixture = (name: string): Buffer => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

// ---------------------------------------------------------------------------
// A tar writer: just enough ustar to build good and hostile archives.
// ---------------------------------------------------------------------------

interface TarEntry {
  readonly name: string;
  readonly data?: string;
  /** ustar type flag; default a regular file. */
  readonly type?: string;
  readonly linkname?: string;
}

function tarBlock(entry: TarEntry): Buffer {
  const data = Buffer.from(entry.data ?? "");
  const header = Buffer.alloc(512);
  header.write(entry.name, 0, 100);
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124);
  header.write("00000000000\0", 136);
  header.write("        ", 148);
  header.write(entry.type ?? "0", 156);
  header.write(entry.linkname ?? "", 157, 100);
  header.write("ustar\x0000", 257);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  const padding = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([header, data, padding]);
}

function tgz(entries: readonly TarEntry[]): Buffer {
  return gzipSync(Buffer.concat([...entries.map(tarBlock), Buffer.alloc(1024)]));
}

// ---------------------------------------------------------------------------
// A fake registry: manifest, attestations, tarball.
// ---------------------------------------------------------------------------

interface Package {
  readonly id: string;
  readonly version: string;
  /** Overrides on the package.json the tarball carries. */
  readonly manifest?: Record<string, unknown>;
  readonly extraEntries?: readonly TarEntry[];
  /** Other things the registry serves, by full URL: the tarballs of the connector's libraries. */
  readonly registryFiles?: Readonly<Record<string, Buffer>>;
}

interface Tampering {
  /** Serve these bytes as the tarball instead of the real ones. */
  readonly tarball?: Buffer;
  /** The sha512 (hex) the statement attests. */
  readonly attestedDigest?: string;
  readonly subjectName?: string;
  readonly workflow?: Record<string, unknown>;
  readonly noAttestations?: boolean;
  readonly noProvenanceInManifest?: boolean;
  readonly tarballUrl?: string;
  readonly attestationsUrl?: string;
  readonly integrity?: string;
  readonly status?: number;
}

function packageEntries(pkg: Package): TarEntry[] {
  const manifest = {
    name: `@pontix/adapter-${pkg.id}`,
    version: pkg.version,
    main: "./dist/index.js",
    peerDependencies: { "@pontix/core": "^0.5.0" },
    ...pkg.manifest,
  };
  return [
    { name: "package/package.json", data: JSON.stringify(manifest) },
    { name: "package/dist/index.js", data: "export default {};\n" },
    { name: "package/mappers.json", data: "{}" },
    ...(pkg.extraEntries ?? []),
  ];
}

function statement(pkg: Package, tarball: Buffer, tampering: Tampering): string {
  const digest = tampering.attestedDigest ?? createHash("sha512").update(tarball).digest("hex");
  return JSON.stringify({
    _type: "https://in-toto.io/Statement/v1",
    subject: [{ name: tampering.subjectName ?? `pkg:npm/%40pontix/adapter-${pkg.id}@${pkg.version}`, digest: { sha512: digest } }],
    predicateType: "https://slsa.dev/provenance/v1",
    predicate: {
      buildDefinition: {
        externalParameters: {
          workflow: {
            ref: "refs/heads/main",
            repository: "https://github.com/getpontix/pontix",
            path: ".github/workflows/release.yml",
            ...tampering.workflow,
          },
        },
      },
    },
  });
}

function bundleOf(payload: string): unknown {
  return {
    mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
    dsseEnvelope: { payload: Buffer.from(payload).toString("base64"), payloadType: "application/vnd.in-toto+json", signatures: [] },
    verificationMaterial: {},
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

interface Fake {
  readonly fetch: typeof fetch;
  readonly requests: string[];
}

/** A registry that serves exactly `pkg`, as tampered. Any other URL is a failure of the test. */
function registryFor(pkg: Package, tampering: Tampering = {}): Fake {
  const name = `@pontix/adapter-${pkg.id}`;
  const encoded = name.replace("/", "%2f");
  const archive = tgz(packageEntries(pkg));
  const served = tampering.tarball ?? archive;
  const requests: string[] = [];
  const integrity = tampering.integrity ?? `sha512-${createHash("sha512").update(archive).digest("base64")}`;

  const handler = async (input: string | URL | Request): Promise<Response> => {
    const url = String(input);
    requests.push(url);
    if (tampering.status !== undefined && url.endsWith(`/${pkg.version}`)) return json({}, tampering.status);
    if (url === `${REGISTRY}/${encoded}/${pkg.version}`) {
      return json({
        name,
        version: pkg.version,
        dist: {
          integrity,
          tarball: tampering.tarballUrl ?? `${REGISTRY}/${name}/-/adapter-${pkg.id}-${pkg.version}.tgz`,
          ...(tampering.noProvenanceInManifest
            ? {}
            : {
                attestations: {
                  url: tampering.attestationsUrl ?? `${REGISTRY}/-/npm/v1/attestations/${encoded}@${pkg.version}`,
                  provenance: { predicateType: "https://slsa.dev/provenance/v1" },
                },
              }),
        },
      });
    }
    if (url === `${REGISTRY}/-/npm/v1/attestations/${encoded}@${pkg.version}`) {
      if (tampering.noAttestations) return json({ error: "not found" }, 404);
      return json({
        attestations: [
          { predicateType: "https://github.com/npm/attestation/tree/main/specs/publish/v0.1", bundle: bundleOf("{}") },
          { predicateType: "https://slsa.dev/provenance/v1", bundle: bundleOf(statement(pkg, archive, tampering)) },
        ],
      });
    }
    const library = pkg.registryFiles?.[url];
    if (library !== undefined) return new Response(new Uint8Array(library), { status: 200 });
    if (url.endsWith(".tgz")) return new Response(new Uint8Array(served), { status: 200 });
    return new Response("unexpected", { status: 500 });
  };
  return { fetch: ((input: string | URL | Request) => handler(input)) as typeof fetch, requests };
}

const accepting: ProvenanceVerifier = { verify: () => Promise.resolve() };

// ---------------------------------------------------------------------------
// The image and the layer on disk
// ---------------------------------------------------------------------------

let root: string;
let layerDir: string;
let imageCore: string;

function writeJson(path: string, body: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(body));
}

function layer(overrides: Partial<ModuleLayerOptions> & { fetch: typeof fetch }): ModuleLayer {
  return new ModuleLayer({
    layerDir,
    tufCachePath: join(root, "tuf"),
    registry: REGISTRY,
    verifier: accepting,
    imageCoreDir: imageCore,
    ...overrides,
  });
}

function activeJson(): unknown {
  return JSON.parse(readFileSync(join(layerDir, "active.json"), "utf8"));
}

/** Everything under the layer: what a refusal must leave untouched. */
function snapshot(): string[] {
  return existsSync(layerDir) ? readdirSync(layerDir).sort() : [];
}

async function refusal(promise: Promise<unknown>): Promise<LayerRefusal> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(LayerRefusal);
    return error as LayerRefusal;
  }
  throw new Error("expected a refusal");
}

async function expectRefused(code: RefusalCode, promise: Promise<unknown>): Promise<void> {
  expect((await refusal(promise)).code).toBe(code);
  expect(snapshot().filter((name) => name !== "active.json")).toEqual([]);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pontix-layer-"));
  layerDir = join(root, "data", "modules");
  imageCore = join(root, "image", "core");
  writeJson(join(imageCore, "package.json"), { name: "@pontix/core", version: "0.5.2" });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------

describe("install", () => {
  it("writes the version directory, links core, and activates it", async () => {
    const pkg = { id: "wallapop", version: "0.6.0" };
    const fake = registryFor(pkg);

    const result = await layer({ fetch: fake.fetch }).install(pkg);

    const directory = join(layerDir, "adapter-wallapop@0.6.0");
    expect(result).toEqual({ id: "wallapop", version: "0.6.0", previous: null, path: directory });
    expect(lstatSync(directory).isDirectory()).toBe(true);
    expect(readFileSync(join(directory, "dist", "index.js"), "utf8")).toBe("export default {};\n");
    expect(readFileSync(join(directory, "mappers.json"), "utf8")).toBe("{}");
    const link = join(directory, "node_modules", "@pontix", "core");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(realpathSync(link)).toBe(realpathSync(imageCore));
    expect(activeJson()).toEqual({ wallapop: "0.6.0" });
    // No temp directory is left behind.
    expect(snapshot()).toEqual(["active.json", "adapter-wallapop@0.6.0"]);
  });

  it("only ever requests the manifest, attestations and tarball of the one package", async () => {
    const pkg = { id: "wallapop", version: "0.6.0" };
    const fake = registryFor(pkg);

    await layer({ fetch: fake.fetch }).install(pkg);

    expect(fake.requests).toEqual([
      `${REGISTRY}/@pontix%2fadapter-wallapop/0.6.0`,
      `${REGISTRY}/-/npm/v1/attestations/@pontix%2fadapter-wallapop@0.6.0`,
      `${REGISTRY}/@pontix/adapter-wallapop/-/adapter-wallapop-0.6.0.tgz`,
    ]);
  });

  it("preserves other ids in active.json and reports the version it replaced", async () => {
    mkdirSync(layerDir, { recursive: true });
    writeFileSync(join(layerDir, "active.json"), JSON.stringify({ telegram: "0.4.1", wallapop: "0.5.5" }));
    const pkg = { id: "wallapop", version: "0.6.0" };

    const result = await layer({ fetch: registryFor(pkg).fetch }).install(pkg);

    expect(result.previous).toBe("0.5.5");
    expect(activeJson()).toEqual({ telegram: "0.4.1", wallapop: "0.6.0" });
  });

  it("reuses a complete version directory instead of unpacking again", async () => {
    const pkg = { id: "wallapop", version: "0.6.0" };
    const target = layer({ fetch: registryFor(pkg).fetch });
    await target.install(pkg);
    const marker = join(layerDir, "adapter-wallapop@0.6.0", "marker");
    writeFileSync(marker, "kept");
    const again = registryFor(pkg);

    await layer({ fetch: again.fetch }).install(pkg);

    expect(readFileSync(marker, "utf8")).toBe("kept");
    expect(again.requests.some((url) => url.endsWith(".tgz"))).toBe(false);
  });

  describe("a reused version directory", () => {
    const wallapop = { id: "wallapop", version: "0.6.0" };

    async function installThenUninstall(pkg: Package): Promise<void> {
      const target = layer({ fetch: registryFor(pkg).fetch });
      await target.install(pkg);
      await target.uninstall(pkg.id);
    }

    it("is refused when the image's core no longer satisfies its peer range, and is not activated", async () => {
      await installThenUninstall(wallapop);
      writeJson(join(imageCore, "package.json"), { name: "@pontix/core", version: "0.6.0" });

      const again = registryFor(wallapop);
      expect((await refusal(layer({ fetch: again.fetch }).install(wallapop))).code).toBe("core_incompatible");

      expect(again.requests.some((url) => url.endsWith(".tgz"))).toBe(false);
      expect(existsSync(join(layerDir, "active.json")) ? activeJson() : {}).toEqual({});
    });

    it("re-points its core link at the current image's copy", async () => {
      await installThenUninstall(wallapop);

      // The image moved: same version, another path.
      const movedCore = join(root, "image2", "core");
      writeJson(join(movedCore, "package.json"), { name: "@pontix/core", version: "0.5.2" });

      await layer({ fetch: registryFor(wallapop).fetch, imageCoreDir: movedCore }).install(wallapop);

      expect(readlinkSync(join(layerDir, "adapter-wallapop@0.6.0", "node_modules", "@pontix", "core"))).toBe(movedCore);
      expect(activeJson()).toEqual({ wallapop: "0.6.0" });
    });
  });

  it("installs the real wallapop 0.5.0 release from its recorded registry answers", async () => {
    const tarball = fixture("wallapop-0.5.0.tgz");
    const manifest = fixture("manifest.json").toString("utf8");
    const attestations = fixture("attestations.json").toString("utf8");
    const fetchFixture = ((input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://registry.npmjs.org/@pontix%2fadapter-wallapop/0.5.0") return Promise.resolve(new Response(manifest));
      if (url === "https://registry.npmjs.org/-/npm/v1/attestations/@pontix%2fadapter-wallapop@0.5.0") {
        return Promise.resolve(new Response(attestations));
      }
      if (url.endsWith("adapter-wallapop-0.5.0.tgz")) return Promise.resolve(new Response(new Uint8Array(tarball)));
      return Promise.resolve(new Response("unexpected", { status: 500 }));
    }) as typeof fetch;

    const result = await new ModuleLayer({
      layerDir,
      tufCachePath: join(root, "tuf"),
      verifier: accepting,
      imageCoreDir: imageCore,
      fetch: fetchFixture,
    }).install({ id: "wallapop", version: "0.5.0" });

    expect(result.version).toBe("0.5.0");
    expect(existsSync(join(layerDir, "adapter-wallapop@0.5.0", "dist", "index.js"))).toBe(true);
    expect(existsSync(join(layerDir, "adapter-wallapop@0.5.0", "mappers.json"))).toBe(true);
  });
});

describe("what is asked for", () => {
  const never = (() => Promise.reject(new Error("no request expected"))) as unknown as typeof fetch;

  it.each(["", "Wallapop", "../etc", "wall apop", "a".repeat(41), "1abc", "wall/../x"])(
    "refuses the id %j as not official, with no request",
    async (id) => {
      await expectRefused("not_official", layer({ fetch: never }).install({ id, version: "1.0.0" }));
    },
  );

  it.each(["latest", "1.0", "^1.0.0", "1.0.0-rc.1", "1.0.0+build", " 1.0.0", "1.0.0/../x"])(
    "refuses the version %j, with no request",
    async (version) => {
      await expectRefused("bad_version", layer({ fetch: never }).install({ id: "wallapop", version }));
    },
  );
});

describe("registry answers", () => {
  const pkg = { id: "wallapop", version: "0.6.0" };

  it("refuses a tarball served from another origin", async () => {
    const fake = registryFor(pkg, { tarballUrl: "https://evil.test/adapter.tgz" });
    await expectRefused("provenance_invalid", layer({ fetch: fake.fetch }).install(pkg));
    expect(fake.requests.some((url) => url.includes("evil.test"))).toBe(false);
  });

  it("refuses attestations advertised on another origin", async () => {
    const fake = registryFor(pkg, { attestationsUrl: "https://evil.test/attestations" });
    await expectRefused("provenance_invalid", layer({ fetch: fake.fetch }).install(pkg));
    expect(fake.requests.some((url) => url.includes("evil.test"))).toBe(false);
  });

  it("refuses an integrity that is not sha512", async () => {
    await expectRefused("integrity_mismatch", layer({ fetch: registryFor(pkg, { integrity: "sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA=" }).fetch }).install(pkg));
  });

  it("maps a network failure and a registry error to network", async () => {
    const down = (() => Promise.reject(new TypeError("fetch failed"))) as unknown as typeof fetch;
    await expectRefused("network", layer({ fetch: down }).install(pkg));
    await expectRefused("network", layer({ fetch: registryFor(pkg, { status: 503 }).fetch }).install(pkg));
  });

  it("refuses an oversized tarball", async () => {
    const fake = registryFor(pkg);
    await expectRefused("too_large", layer({ fetch: fake.fetch, maxTarballBytes: 100 }).install(pkg));
  });
});

describe("provenance", () => {
  const pkg = { id: "wallapop", version: "0.6.0" };

  it("refuses a version with no attestations, and one that does not advertise any", async () => {
    await expectRefused("no_provenance", layer({ fetch: registryFor(pkg, { noAttestations: true }).fetch }).install(pkg));
    await expectRefused("no_provenance", layer({ fetch: registryFor(pkg, { noProvenanceInManifest: true }).fetch }).install(pkg));
  });

  it("fails closed when the verifier rejects the bundle", async () => {
    const rejecting: ProvenanceVerifier = {
      verify: () => Promise.reject(new LayerRefusal("provenance_invalid", "bad signature")),
    };
    const fake = registryFor(pkg);
    await expectRefused("provenance_invalid", layer({ fetch: fake.fetch, verifier: rejecting }).install(pkg));
    // The tarball is never even downloaded.
    expect(fake.requests.some((url) => url.endsWith(".tgz"))).toBe(false);
  });

  it("surfaces a wrong signer as an identity mismatch", async () => {
    const wrongSigner: ProvenanceVerifier = {
      verify: () => Promise.reject(new LayerRefusal("identity_mismatch", "someone else")),
    };
    await expectRefused("identity_mismatch", layer({ fetch: registryFor(pkg).fetch, verifier: wrongSigner }).install(pkg));
  });

  it("hands the verifier the bundle of the SLSA provenance entry, not the publish attestation", async () => {
    const seen: unknown[] = [];
    const recording: ProvenanceVerifier = {
      verify: (bundle) => {
        seen.push(bundle);
        return Promise.resolve();
      },
    };
    await layer({ fetch: registryFor(pkg).fetch, verifier: recording }).install(pkg);

    expect(seen).toHaveLength(1);
    const payload = (seen[0] as { dsseEnvelope: { payload: string } }).dsseEnvelope.payload;
    expect(JSON.parse(Buffer.from(payload, "base64").toString()).predicateType).toBe("https://slsa.dev/provenance/v1");
  });

  it("refuses an attested digest that is not the published integrity", async () => {
    const other = createHash("sha512").update("something else").digest("hex");
    await expectRefused("integrity_mismatch", layer({ fetch: registryFor(pkg, { attestedDigest: other }).fetch }).install(pkg));
  });

  it("refuses a statement about another package or version", async () => {
    await expectRefused(
      "provenance_invalid",
      layer({ fetch: registryFor(pkg, { subjectName: "pkg:npm/%40pontix/adapter-telegram@0.6.0" }).fetch }).install(pkg),
    );
    await expectRefused(
      "provenance_invalid",
      layer({ fetch: registryFor(pkg, { subjectName: "pkg:npm/@pontix/adapter-wallapop@0.6.0" }).fetch }).install(pkg),
    );
  });

  it.each([
    ["repository", { repository: "https://github.com/someone-else/pontix" }],
    ["path", { path: ".github/workflows/other.yml" }],
    ["ref", { ref: "refs/heads/feature" }],
    ["tag ref", { ref: "refs/tags/v1" }],
  ])("refuses a workflow with the wrong %s", async (_label, workflow) => {
    await expectRefused("identity_mismatch", layer({ fetch: registryFor(pkg, { workflow }).fetch }).install(pkg));
  });

  it("pins the signer to this project's release workflow on main", () => {
    const san = "https://github.com/getpontix/pontix/.github/workflows/release.yml@refs/heads/main";
    const pattern = new RegExp(CERTIFICATE_IDENTITY);
    expect(pattern.test(san)).toBe(true);
    expect(pattern.test(`${san}x`)).toBe(false);
    expect(pattern.test("https://github.com/getpontix/pontix/.github/workflows/release.yml@refs/heads/dev")).toBe(false);
    expect(pattern.test("https://github.com/evil/getpontix/pontix/.github/workflows/release.yml@refs/heads/main")).toBe(false);
  });
});

describe("integrity", () => {
  const pkg = { id: "wallapop", version: "0.6.0" };

  it("refuses a tampered tarball and writes nothing", async () => {
    const tampered = tgz([...packageEntries(pkg), { name: "package/dist/evil.js", data: "steal()" }]);
    await expectRefused("integrity_mismatch", layer({ fetch: registryFor(pkg, { tarball: tampered }).fetch }).install(pkg));
  });

  it("refuses the recorded real tarball with one byte changed", async () => {
    const real = fixture("wallapop-0.5.0.tgz");
    const flipped = Buffer.from(real);
    flipped[flipped.length - 20] = (flipped[flipped.length - 20] as number) ^ 0xff;
    const fetchFixture = ((input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/0.5.0")) return Promise.resolve(new Response(fixture("manifest.json")));
      if (url.includes("attestations")) return Promise.resolve(new Response(fixture("attestations.json")));
      return Promise.resolve(new Response(new Uint8Array(flipped)));
    }) as typeof fetch;

    await expectRefused(
      "integrity_mismatch",
      new ModuleLayer({
        layerDir,
        tufCachePath: join(root, "tuf"),
        verifier: accepting,
        imageCoreDir: imageCore,
          fetch: fetchFixture,
      }).install({ id: "wallapop", version: "0.5.0" }),
    );
  });
});

describe("archive safety", () => {
  const install = (entries: readonly TarEntry[]): Promise<unknown> => {
    const pkg = { id: "wallapop", version: "0.6.0", extraEntries: entries };
    return layer({ fetch: registryFor(pkg).fetch }).install(pkg);
  };

  it.each([
    ["a symlink", { name: "package/dist/link.js", type: "2", linkname: "/etc/passwd" }],
    ["a hardlink", { name: "package/dist/hard.js", type: "1", linkname: "package/dist/index.js" }],
    ["a device", { name: "package/dist/dev", type: "3" }],
    ["a fifo", { name: "package/dist/pipe", type: "6" }],
    ["an absolute path", { name: "/etc/cron.d/x", data: "x" }],
    ["a traversal", { name: "package/../../escape.js", data: "x" }],
    ["a traversal in the middle", { name: "package/dist/../../escape.js", data: "x" }],
    ["a second top-level folder beside package/", { name: "other/index.js", data: "x" }],
    ["a bundled node_modules", { name: "package/node_modules/@pontix/core/index.js", data: "x" }],
    ["a backslash path", { name: "package/dist\\..\\x.js", data: "x" }],
  ])("refuses an archive with %s and writes nothing", async (_label, entry) => {
    await expectRefused("unsafe_archive", install([entry]));
  });

  it("reads an archive whose one top-level folder is not package/, as @types/events ships under events/", () => {
    const files = readPackageTarball(
      tgz([
        { name: "events/", type: "5" },
        { name: "events/package.json", data: "{}" },
        { name: "events/index.d.ts", data: "export {};" },
      ]),
    );
    expect(files.map((file) => file.path).sort()).toEqual(["index.d.ts", "package.json"]);
  });

  it("refuses bytes that are not gzip", async () => {
    expect(() => readPackageTarball(Buffer.from("not a tarball"))).toThrow(LayerRefusal);
  });

  it("refuses a header whose checksum does not match", () => {
    const archive = tgz([{ name: "package/package.json", data: "{}" }]);
    const raw = gunzipSync(archive);
    raw[10] = raw[10] === 0x41 ? 0x42 : 0x41;
    expect(() => readPackageTarball(gzipSync(raw))).toThrow(/checksum/);
  });

  it("reads a long path from a pax header", () => {
    const long = `package/${"deep/".repeat(30)}file.js`;
    const body = `path=${long}\n`;
    // A pax record is "<length> <key>=<value>\n", the length counting its own digits.
    let length = body.length + 2;
    while (String(length).length + 1 + body.length !== length) length += 1;
    const pax = `${length} ${body}`;
    const archive = gzipSync(
      Buffer.concat([
        tarBlock({ name: "PaxHeader", type: "x", data: pax }),
        tarBlock({ name: "short", data: "x" }),
        Buffer.alloc(1024),
      ]),
    );

    expect(readPackageTarball(archive).map((file) => file.path)).toEqual([`${"deep/".repeat(30)}file.js`]);
  });
});

describe("package checks", () => {
  it("refuses a package whose manifest names another package or version", async () => {
    const pkg = { id: "wallapop", version: "0.6.0", manifest: { name: "@pontix/adapter-telegram" } };
    await expectRefused("invalid_package", layer({ fetch: registryFor(pkg).fetch }).install(pkg));
    const other = { id: "wallapop", version: "0.6.0", manifest: { version: "9.9.9" } };
    await expectRefused("invalid_package", layer({ fetch: registryFor(other).fetch }).install(other));
  });

  it("refuses a package without its entrypoint or without a core peer", async () => {
    const noMain = { id: "wallapop", version: "0.6.0", manifest: { main: "./dist/missing.js" } };
    await expectRefused("invalid_package", layer({ fetch: registryFor(noMain).fetch }).install(noMain));
    const noPeer = { id: "wallapop", version: "0.6.0", manifest: { peerDependencies: {} } };
    await expectRefused("invalid_package", layer({ fetch: registryFor(noPeer).fetch }).install(noPeer));
  });

  it("refuses a core peer range the image's core does not satisfy", async () => {
    const pkg = { id: "wallapop", version: "0.6.0", manifest: { peerDependencies: { "@pontix/core": "^0.6.0" } } };
    const refused = await refusal(layer({ fetch: registryFor(pkg).fetch }).install(pkg));
    expect(refused.code).toBe("core_incompatible");
    expect(refused.message).toContain("needs a new image");
    expect(snapshot()).toEqual([]);
  });

  it("refuses any dependency outside the contract, and any other peer", async () => {
    const dependency = { id: "wallapop", version: "0.6.0", manifest: { dependencies: { lodash: "4.17.21" } } };
    await expectRefused("deps_manifest_missing", layer({ fetch: registryFor(dependency).fetch }).install(dependency));
    const core = { id: "wallapop", version: "0.6.0", manifest: { dependencies: { "@pontix/core": "0.5.2" } } };
    await expectRefused("deps_manifest_invalid", layer({ fetch: registryFor(core).fetch }).install(core));
    const peer = { id: "wallapop", version: "0.6.0", manifest: { peerDependencies: { "@pontix/core": "^0.5.0", react: "*" } } };
    await expectRefused("dependency_changed", layer({ fetch: registryFor(peer).fetch }).install(peer));
    const optional = { id: "wallapop", version: "0.6.0", manifest: { optionalDependencies: { fsevents: "2.3.3" } } };
    await expectRefused("deps_manifest_missing", layer({ fetch: registryFor(optional).fetch }).install(optional));
    const bundled = { id: "wallapop", version: "0.6.0", manifest: { bundleDependencies: ["x"] } };
    await expectRefused("dependency_changed", layer({ fetch: registryFor(bundled).fetch }).install(bundled));
  });

  it("never runs a lifecycle script", async () => {
    const marker = join(root, "ran");
    const pkg = {
      id: "wallapop",
      version: "0.6.0",
      manifest: { scripts: { preinstall: `touch ${marker}`, install: `touch ${marker}`, postinstall: `touch ${marker}` } },
    };

    await layer({ fetch: registryFor(pkg).fetch }).install(pkg);

    expect(existsSync(marker)).toBe(false);
  });
});

describe("concurrency", () => {
  it("serializes installs: the second starts only after the first finished", async () => {
    const first = { id: "wallapop", version: "0.6.0" };
    const second = { id: "telegram", version: "0.5.0" };
    const one = registryFor(first);
    const two = registryFor(second);
    const requests: string[] = [];
    const combined = ((input: string | URL | Request) => {
      const url = String(input);
      requests.push(url);
      return (url.includes("wallapop") ? one : two).fetch(input);
    }) as typeof fetch;

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    let held = 0;
    const gated: ProvenanceVerifier = {
      verify: async () => {
        held += 1;
        if (held === 1) await gate;
      },
    };
    const target = layer({ fetch: combined, verifier: gated });

    const a = target.install(first);
    const b = target.install(second);
    await new Promise((resolveTick) => setTimeout(resolveTick, 50));
    // The first is parked inside the verifier; the second has not asked for anything.
    expect(requests.filter((url) => url.includes("telegram"))).toEqual([]);

    release();
    await Promise.all([a, b]);

    expect(activeJson()).toEqual({ telegram: "0.5.0", wallapop: "0.6.0" });
    expect(requests.findIndex((url) => url.includes("telegram"))).toBeGreaterThan(
      requests.map((url) => url.includes("wallapop")).lastIndexOf(true),
    );
  });

  it("keeps working after a refused install, on the same instance", async () => {
    const bad = { id: "wallapop", version: "0.6.0" };
    const good = { id: "telegram", version: "0.5.0" };
    const badRegistry = registryFor(bad, { noAttestations: true });
    const goodRegistry = registryFor(good);
    const fetchBoth = ((input: string | URL | Request) =>
      String(input).includes("wallapop") ? badRegistry.fetch(input) : goodRegistry.fetch(input)) as typeof fetch;
    const target = layer({ fetch: fetchBoth });

    await expectRefused("no_provenance", target.install(bad));
    await expect(target.install(good)).resolves.toMatchObject({ version: "0.5.0" });
    expect(activeJson()).toEqual({ telegram: "0.5.0" });
  });
});

/** Installs `id` at each version in turn, as the panel's Update button does. */
async function installEach(id: string, versions: readonly string[]): Promise<void> {
  for (const version of versions) {
    const pkg = { id, version };
    await layer({ fetch: registryFor(pkg).fetch }).install(pkg);
  }
}

function previousEntries(): Record<string, { version: string; keptAt: string }> {
  return JSON.parse(readFileSync(join(layerDir, "previous.json"), "utf8"));
}

/** What `previous.json` keeps, by connector: the version only. */
function previousJson(): unknown {
  return Object.fromEntries(Object.entries(previousEntries()).map(([id, entry]) => [id, entry.version]));
}

describe("keeping the previous version", () => {
  it("keeps nothing for a first install", async () => {
    await installEach("wallapop", ["0.5.0"]);

    expect(existsSync(join(layerDir, "previous.json"))).toBe(false);
  });

  it("stamps when the version was kept, by the injected clock, and refreshes it when going back", async () => {
    const first = Date.parse("2026-12-01T10:00:00.000Z");
    const later = Date.parse("2026-12-05T09:30:00.000Z");
    const pkg5 = { id: "wallapop", version: "0.5.0" };
    const pkg6 = { id: "wallapop", version: "0.6.0" };
    await layer({ fetch: registryFor(pkg5).fetch, now: () => first }).install(pkg5);
    await layer({ fetch: registryFor(pkg6).fetch, now: () => first }).install(pkg6);
    expect(previousEntries()).toEqual({ wallapop: { version: "0.5.0", keptAt: "2026-12-01T10:00:00.000Z" } });

    await layer({ fetch: registryFor(pkg5).fetch, now: () => later }).rollback("wallapop");

    // The version it left is kept now, so the way back to it is offered again.
    expect(previousEntries()).toEqual({ wallapop: { version: "0.6.0", keptAt: "2026-12-05T09:30:00.000Z" } });
  });

  it("reads an older build's plain version as kept when the file was last written, and migrates it on the next write", async () => {
    await installEach("wallapop", ["0.5.0", "0.6.0"]);
    const written = new Date("2026-11-20T08:00:00.000Z");
    writeFileSync(join(layerDir, "previous.json"), JSON.stringify({ wallapop: "0.5.0", telegram: "0.1.0" }));
    utimesSync(join(layerDir, "previous.json"), written, written);

    await layer({ fetch: registryFor({ id: "wallapop", version: "0.5.0" }).fetch, now: () => Date.parse("2026-12-05T09:30:00.000Z") }).rollback("wallapop");

    expect(previousEntries()).toEqual({
      wallapop: { version: "0.6.0", keptAt: "2026-12-05T09:30:00.000Z" },
      telegram: { version: "0.1.0", keptAt: written.toISOString() },
    });
  });

  it("keeps the version an update replaced, files and record, next to the new one", async () => {
    await installEach("wallapop", ["0.5.0", "0.6.0"]);

    expect(activeJson()).toEqual({ wallapop: "0.6.0" });
    expect(previousJson()).toEqual({ wallapop: "0.5.0" });
    expect(snapshot()).toEqual(["active.json", "adapter-wallapop@0.5.0", "adapter-wallapop@0.6.0", "previous.json"]);
    expect(existsSync(join(layerDir, "adapter-wallapop@0.5.0", "dist", "index.js"))).toBe(true);
  });

  it("holds only one: a second update replaces the kept version, and the next start's cleanup deletes its files", async () => {
    await installEach("wallapop", ["0.5.0", "0.6.0", "0.7.0"]);

    expect(activeJson()).toEqual({ wallapop: "0.7.0" });
    expect(previousJson()).toEqual({ wallapop: "0.6.0" });
    // A running server may still load from a dropped directory, so it waits for the start.
    expect(existsSync(join(layerDir, "adapter-wallapop@0.5.0"))).toBe(true);
    await layer({ fetch: registryFor({ id: "wallapop", version: "0.7.0" }).fetch }).cleanup();
    expect(snapshot()).toEqual(["active.json", "adapter-wallapop@0.6.0", "adapter-wallapop@0.7.0", "previous.json"]);
  });

  it("keeps one version per connector, independently", async () => {
    await installEach("wallapop", ["0.5.0", "0.6.0"]);
    await installEach("telegram", ["0.1.0"]);
    await installEach("telegram", ["0.2.0"]);

    expect(previousJson()).toEqual({ wallapop: "0.5.0", telegram: "0.1.0" });
  });

  it("changes nothing when the active version is installed again", async () => {
    await installEach("wallapop", ["0.5.0", "0.6.0", "0.6.0"]);

    expect(previousJson()).toEqual({ wallapop: "0.5.0" });
    expect(snapshot()).toEqual(["active.json", "adapter-wallapop@0.5.0", "adapter-wallapop@0.6.0", "previous.json"]);
  });

  it("leaves what was kept alone when an update is refused", async () => {
    await installEach("wallapop", ["0.5.0", "0.6.0"]);
    const bad = { id: "wallapop", version: "0.7.0" };

    await refusal(layer({ fetch: registryFor(bad, { noAttestations: true }).fetch }).install(bad));

    expect(activeJson()).toEqual({ wallapop: "0.6.0" });
    expect(previousJson()).toEqual({ wallapop: "0.5.0" });
  });
});

describe("rollback", () => {
  const fetcher = registryFor({ id: "x", version: "1.0.0" }).fetch;
  /** A refusal here leaves the layer as it was, so unlike `expectRefused` it does not expect an empty one. */
  const refuses = async (code: RefusalCode, promise: Promise<unknown>): Promise<void> => {
    expect((await refusal(promise)).code).toBe(code);
  };

  it("swaps the active and the kept version, without a request", async () => {
    await installEach("wallapop", ["0.5.0", "0.6.0"]);
    const never = (() => Promise.reject(new Error("no request expected"))) as unknown as typeof fetch;

    const result = await layer({ fetch: never }).rollback("wallapop");

    expect(result).toEqual({ id: "wallapop", from: "0.6.0", to: "0.5.0" });
    expect(activeJson()).toEqual({ wallapop: "0.5.0" });
    expect(previousJson()).toEqual({ wallapop: "0.6.0" });
    expect(snapshot()).toEqual(["active.json", "adapter-wallapop@0.5.0", "adapter-wallapop@0.6.0", "previous.json"]);
  });

  it("can be undone by going back again, and a cleanup in between deletes neither version", async () => {
    await installEach("wallapop", ["0.5.0", "0.6.0"]);
    await layer({ fetch: fetcher }).rollback("wallapop");
    await layer({ fetch: fetcher }).cleanup();

    const result = await layer({ fetch: fetcher }).rollback("wallapop");

    expect(result).toEqual({ id: "wallapop", from: "0.5.0", to: "0.6.0" });
    expect(activeJson()).toEqual({ wallapop: "0.6.0" });
    expect(previousJson()).toEqual({ wallapop: "0.5.0" });
  });

  it("keeps the other connectors as they were", async () => {
    await installEach("telegram", ["0.1.0"]);
    await installEach("wallapop", ["0.5.0", "0.6.0"]);

    await layer({ fetch: fetcher }).rollback("wallapop");

    expect(activeJson()).toEqual({ telegram: "0.1.0", wallapop: "0.5.0" });
  });

  it("makes an update after a rollback keep the version the rollback left", async () => {
    await installEach("wallapop", ["0.5.0", "0.6.0"]);
    await layer({ fetch: fetcher }).rollback("wallapop");

    await installEach("wallapop", ["0.7.0"]);

    expect(activeJson()).toEqual({ wallapop: "0.7.0" });
    expect(previousJson()).toEqual({ wallapop: "0.5.0" });
    // 0.6.0 may still be what the running server loaded, so only the start's cleanup removes it.
    expect(existsSync(join(layerDir, "adapter-wallapop@0.6.0"))).toBe(true);
    await layer({ fetch: fetcher }).cleanup();
    expect(existsSync(join(layerDir, "adapter-wallapop@0.6.0"))).toBe(false);
  });

  it("refuses no_previous when none is kept, and writes nothing", async () => {
    await installEach("wallapop", ["0.5.0"]);
    const before = snapshot();

    await refuses("no_previous", layer({ fetch: fetcher }).rollback("wallapop"));

    expect(snapshot()).toEqual(before);
    expect(activeJson()).toEqual({ wallapop: "0.5.0" });
  });

  it("refuses no_previous when the record names the active version, as a stop between its two writes leaves it", async () => {
    await installEach("wallapop", ["0.5.0", "0.6.0"]);
    writeFileSync(join(layerDir, "previous.json"), JSON.stringify({ wallapop: "0.6.0" }));

    await refuses("no_previous", layer({ fetch: fetcher }).rollback("wallapop"));
  });

  it("refuses no_previous when the kept files are gone", async () => {
    await installEach("wallapop", ["0.5.0", "0.6.0"]);
    rmSync(join(layerDir, "adapter-wallapop@0.5.0"), { recursive: true, force: true });

    await refuses("no_previous", layer({ fetch: fetcher }).rollback("wallapop"));
    expect(activeJson()).toEqual({ wallapop: "0.6.0" });
  });

  it("refuses core_incompatible when the kept version no longer fits the image's core, and stays where it is", async () => {
    await installEach("wallapop", ["0.5.0", "0.6.0"]);
    writeJson(join(imageCore, "package.json"), { name: "@pontix/core", version: "0.6.0" });

    await refuses("core_incompatible", layer({ fetch: fetcher }).rollback("wallapop"));

    expect(activeJson()).toEqual({ wallapop: "0.6.0" });
    expect(previousJson()).toEqual({ wallapop: "0.5.0" });
  });

  it("refuses not_installed for a connector the layer does not hold", async () => {
    await refuses("not_installed", layer({ fetch: fetcher }).rollback("wallapop"));
  });

  it("refuses an id that is not a connector id", async () => {
    await refuses("not_official", layer({ fetch: fetcher }).rollback("../x"));
  });

  it("refuses busy while an install is running, and goes back once it has finished", async () => {
    await installEach("wallapop", ["0.5.0", "0.6.0"]);
    const next = { id: "wallapop", version: "0.7.0" };
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const slow: ProvenanceVerifier = { verify: () => gate };
    const target = layer({ fetch: registryFor(next).fetch, verifier: slow });

    const installing = target.install(next);
    await expect(target.rollback("wallapop")).rejects.toMatchObject({ code: "busy" });
    expect(activeJson()).toEqual({ wallapop: "0.6.0" });

    release();
    await installing;
    await expect(target.rollback("wallapop")).resolves.toEqual({ id: "wallapop", from: "0.7.0", to: "0.6.0" });
  });
});

/**
 * The image carries no connector, so the layer is the only copy there is: every
 * install gets the same checks, and a library comes only from the pinned manifest.
 */
describe("a connector installed into the layer", () => {
  const renfe = { id: "renfe", version: "0.2.0" };

  it("installs under the same checks, linking only the image's core", async () => {
    const fake = registryFor(renfe);

    const result = await layer({ fetch: fake.fetch }).install(renfe);

    const directory = join(layerDir, "adapter-renfe@0.2.0");
    expect(result).toEqual({ id: "renfe", version: "0.2.0", previous: null, path: directory });
    expect(activeJson()).toEqual({ renfe: "0.2.0" });
    expect(readdirSync(join(directory, "node_modules")).sort()).toEqual(["@pontix"]);
    expect(realpathSync(join(directory, "node_modules", "@pontix", "core"))).toBe(realpathSync(imageCore));
    // Exactly what an update asks the registry for, and nothing else.
    expect(fake.requests).toEqual([
      `${REGISTRY}/@pontix%2fadapter-renfe/0.2.0`,
      `${REGISTRY}/-/npm/v1/attestations/@pontix%2fadapter-renfe@0.2.0`,
      `${REGISTRY}/@pontix/adapter-renfe/-/adapter-renfe-0.2.0.tgz`,
    ]);
  });

  it("still asks the verifier, and refuses what it refuses", async () => {
    const verifier: ProvenanceVerifier = {
      verify: () => Promise.reject(new LayerRefusal("identity_mismatch", "someone else signed it")),
    };
    await expectRefused("identity_mismatch", layer({ fetch: registryFor(renfe).fetch, verifier }).install(renfe));
  });

  it("still fails closed without provenance, on a wrong digest and on a tampered tarball", async () => {
    await expectRefused("no_provenance", layer({ fetch: registryFor(renfe, { noAttestations: true }).fetch }).install(renfe));
    await expectRefused("integrity_mismatch", layer({ fetch: registryFor(renfe, { attestedDigest: "00".repeat(64) }).fetch }).install(renfe));
    await expectRefused("integrity_mismatch", layer({ fetch: registryFor(renfe, { tarball: Buffer.from("not the package") }).fetch }).install(renfe));
    await expectRefused(
      "identity_mismatch",
      layer({ fetch: registryFor(renfe, { workflow: { repository: "https://github.com/someone/else" } }).fetch }).install(renfe),
    );
  });

  it("still refuses an id that is not a plain official connector, and a version that is not a plain release", async () => {
    for (const id of ["../renfe", "Renfe", "renfe@evil", "", "a".repeat(41)]) {
      await expectRefused("not_official", layer({ fetch: registryFor(renfe).fetch }).install({ id, version: "0.2.0" }));
    }
    for (const version of ["0.2.0-beta.1", "^0.2.0", "latest", "0.2"]) {
      await expectRefused("bad_version", layer({ fetch: registryFor(renfe).fetch }).install({ id: "renfe", version }));
    }
  });

  it("still refuses a core the image does not satisfy: it needs a new image", async () => {
    const pkg = { ...renfe, manifest: { peerDependencies: { "@pontix/core": "^0.6.0" } } };
    const refused = await refusal(layer({ fetch: registryFor(pkg).fetch }).install(pkg));
    expect(refused.code).toBe("core_incompatible");
    expect(refused.message).toContain("needs a new image");
    expect(snapshot()).toEqual([]);
  });

  it("refuses a library it published without a pinned manifest, saying so", async () => {
    const withLibrary = { ...renfe, manifest: { dependencies: { lodash: "4.17.21" } } };
    const refused = await refusal(layer({ fetch: registryFor(withLibrary).fetch }).install(withLibrary));
    expect(refused.code).toBe("deps_manifest_missing");
    expect(refused.message).toContain("pontix-deps.json");
    expect(refused.message).toContain("newer release");
    expect(snapshot()).toEqual([]);

    const optional = { ...renfe, manifest: { optionalDependencies: { fsevents: "2.3.3" } } };
    await expectRefused("deps_manifest_missing", layer({ fetch: registryFor(optional).fetch }).install(optional));
  });

  it("does not let the contract's exception for telegram stand in for a pinned manifest", async () => {
    const pkg = { id: "telegram", version: "0.5.0", manifest: { dependencies: { "@mtcute/core": "0.20.0" } } };
    await expectRefused("deps_manifest_missing", layer({ fetch: registryFor(pkg).fetch }).install(pkg));
  });

  it("is installed again as an update, reporting the version it replaced", async () => {
    await layer({ fetch: registryFor(renfe).fetch }).install(renfe);
    const next = { id: "renfe", version: "0.3.0" };

    const result = await layer({ fetch: registryFor(next).fetch }).install(next);

    expect(result.previous).toBe("0.2.0");
    expect(activeJson()).toEqual({ renfe: "0.3.0" });
  });
});

/**
 * A connector that brings libraries: they come from the
 * `pontix-deps.json` inside the signed tarball, each pinned by integrity, fetched
 * from the registry's own origin and laid out pnpm-style.
 */
describe("a connector with pinned libraries", () => {
  interface Library {
    readonly name: string;
    readonly version: string;
    readonly edges?: Record<string, string>;
    readonly optionalEdges?: Record<string, string>;
    readonly manifest?: Record<string, unknown>;
    readonly extra?: readonly TarEntry[];
  }

  const libraryUrl = (lib: Library): string => `${REGISTRY}/${lib.name}/-/${lib.name.split("/").pop() as string}-${lib.version}.tgz`;
  const integrityOf = (bytes: Buffer): string => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

  function libraryTarball(lib: Library): Buffer {
    const requires = Object.keys(lib.edges ?? {})
      .map((dependency) => `${JSON.stringify(dependency)}: require(${JSON.stringify(dependency)})`)
      .join(", ");
    return tgz([
      { name: "package/package.json", data: JSON.stringify({ name: lib.name, version: lib.version, main: "index.js", ...lib.manifest }) },
      { name: "package/index.js", data: `module.exports = { id: ${JSON.stringify(`${lib.name}@${lib.version}`)}, deps: { ${requires} } };\n` },
      ...(lib.extra ?? []),
    ]);
  }

  interface Options {
    readonly id?: string;
    /** What the connector's own package.json declares; defaults to `direct`. */
    readonly declared?: Record<string, string>;
    /** Overrides on the pontix-deps.json document. */
    readonly document?: Record<string, unknown>;
    /** Overrides on single entries of the document, by name. */
    readonly entry?: Record<string, Record<string, unknown>>;
    readonly omitManifest?: boolean;
    /** Declared names the connector lists under optionalDependencies. */
    readonly optionalNames?: readonly string[];
  }

  /** A signed-looking package whose manifest pins `libs`, and a registry that serves them. */
  function pinned(libs: readonly Library[], direct: Record<string, string>, options: Options = {}): Package {
    const id = options.id ?? "telegram";
    const version = "0.6.0";
    const registryFiles: Record<string, Buffer> = {};
    const entries = libs.map((lib) => {
      const bytes = libraryTarball(lib);
      registryFiles[libraryUrl(lib)] = bytes;
      return { name: lib.name, version: lib.version, integrity: integrityOf(bytes), dependencies: lib.edges ?? {}, ...(lib.optionalEdges === undefined ? {} : { optionalDependencies: lib.optionalEdges }), ...options.entry?.[lib.name] };
    });
    const document = { format: 1, package: `@pontix/adapter-${id}`, version, direct, dependencies: entries, ...options.document };
    return {
      id,
      version,
      manifest: {
        dependencies: Object.fromEntries(Object.entries(options.declared ?? direct).filter(([name]) => !options.optionalNames?.includes(name))),
        ...(options.optionalNames === undefined
          ? {}
          : { optionalDependencies: Object.fromEntries(Object.entries(options.declared ?? direct).filter(([name]) => options.optionalNames?.includes(name))) }),
      },
      extraEntries: options.omitManifest ? [] : [{ name: "package/pontix-deps.json", data: JSON.stringify(document) }],
      registryFiles,
    };
  }

  /** Two levels, two versions of one library, and a scoped one. */
  const standard = (options: Options = {}): Package =>
    pinned(
      [
        { name: "top", version: "1.0.0", edges: { mid: "2.0.0", leaf: "1.0.0", "@scope/util": "3.1.0" } },
        { name: "mid", version: "2.0.0", edges: { leaf: "2.0.0" } },
        { name: "leaf", version: "1.0.0" },
        { name: "leaf", version: "2.0.0" },
        { name: "@scope/util", version: "3.1.0" },
      ],
      { top: "1.0.0" },
      options,
    );

  const install = (pkg: Package, overrides: Partial<ModuleLayerOptions> = {}): Promise<unknown> =>
    layer({ fetch: registryFor(pkg).fetch, ...overrides }).install(pkg);

  it("installs the whole closure so Node resolves each package's own versions", async () => {
    const pkg = standard();
    const fake = registryFor(pkg);

    await layer({ fetch: fake.fetch }).install(pkg);

    const directory = join(layerDir, "adapter-telegram@0.6.0");
    expect(activeJson()).toEqual({ telegram: "0.6.0" });
    expect(readdirSync(join(directory, "node_modules")).sort()).toEqual([".pontix-deps", "@pontix", "top"]);
    expect(realpathSync(join(directory, "node_modules", "@pontix", "core"))).toBe(realpathSync(imageCore));

    const resolved = createRequire(join(directory, "package.json"))("top") as { id: string; deps: Record<string, { id: string; deps: Record<string, { id: string }> }> };
    expect(resolved.id).toBe("top@1.0.0");
    expect(resolved.deps["leaf"]?.id).toBe("leaf@1.0.0");
    expect(resolved.deps["mid"]?.deps["leaf"]?.id).toBe("leaf@2.0.0");
    expect(resolved.deps["@scope/util"]?.id).toBe("@scope/util@3.1.0");

    // Only the registry, only what the manifest names, nothing else.
    const libraries = fake.requests.filter((url) => !url.includes("adapter-telegram") && !url.includes("attestations"));
    expect(libraries.sort()).toEqual(
      [
        `${REGISTRY}/@scope/util/-/util-3.1.0.tgz`,
        `${REGISTRY}/leaf/-/leaf-1.0.0.tgz`,
        `${REGISTRY}/leaf/-/leaf-2.0.0.tgz`,
        `${REGISTRY}/mid/-/mid-2.0.0.tgz`,
        `${REGISTRY}/top/-/top-1.0.0.tgz`,
      ].sort(),
    );
    expect(fake.requests.every((url) => url.startsWith(`${REGISTRY}/`))).toBe(true);
    expect(snapshot().sort()).toEqual(["active.json", "adapter-telegram@0.6.0"]);
  });

  it("refuses a closure that outlasts the install deadline, leaves nothing, and releases the lock", async () => {
    const pkg = standard();
    const fake = registryFor(pkg);
    const hung = `${REGISTRY}/mid/-/mid-2.0.0.tgz`;
    // A registry that takes the request and never answers, and ignores the abort signal.
    const stalling = ((input: string | URL | Request, init?: RequestInit) =>
      String(input) === hung ? new Promise<Response>(() => undefined) : fake.fetch(input, init)) as typeof fetch;
    const subject = layer({ fetch: stalling, installDeadlineMs: 150 });

    const first = subject.install(pkg);
    const second = subject.install(pkg);
    expect((await refusal(first)).code).toBe("install_timeout");
    // The second install ran only once the first let go of the lock, and had the same fate.
    expect((await refusal(second)).code).toBe("install_timeout");
    expect(snapshot()).toEqual([]);

    // The layer still works: the same connector installs once the registry answers.
    const healthy = layer({ fetch: fake.fetch, installDeadlineMs: 5_000 });
    await healthy.install(pkg);
    expect(activeJson()).toEqual({ telegram: "0.6.0" });
    expect(snapshot().sort()).toEqual(["active.json", "adapter-telegram@0.6.0"]);
  });

  it("keeps an earlier active.json when a later install times out", async () => {
    const pkg = standard();
    await layer({ fetch: registryFor(pkg).fetch }).install(pkg);
    const newer = { ...standard(), version: "0.7.0" };
    const stalling = (() => new Promise<Response>(() => undefined)) as typeof fetch;
    expect((await refusal(layer({ fetch: stalling, installDeadlineMs: 100 }).install(newer))).code).toBe("install_timeout");
    expect(activeJson()).toEqual({ telegram: "0.6.0" });
    expect(snapshot().sort()).toEqual(["active.json", "adapter-telegram@0.6.0"]);
  });

  it("accepts an empty closure for a connector without libraries, and no manifest when it declares none", async () => {
    await install(pinned([], {}, { id: "renfe" }));
    await install({ id: "wallapop", version: "0.6.0" });
    expect(activeJson()).toEqual({ renfe: "0.6.0", wallapop: "0.6.0" });
  });

  it("refuses a library whose bytes are not the pinned integrity, and writes nothing", async () => {
    const pkg = standard();
    const swapped = { ...pkg, registryFiles: { ...pkg.registryFiles, [`${REGISTRY}/mid/-/mid-2.0.0.tgz`]: libraryTarball({ name: "mid", version: "2.0.0", extra: [{ name: "package/evil.js", data: "x" }] }) } };
    const refused = await refusal(install(swapped));
    expect(refused.code).toBe("integrity_mismatch");
    expect(refused.message).toContain("mid@2.0.0");
    expect(snapshot()).toEqual([]);
  });

  it("refuses a range, a tag or a missing version anywhere in the manifest", async () => {
    await expectRefused("deps_manifest_invalid", install(pinned([{ name: "top", version: "1.0.0" }], { top: "^1.0.0" }, { declared: { top: "1.0.0" } })));
    await expectRefused("deps_manifest_invalid", install(pinned([{ name: "top", version: "latest" }], { top: "1.0.0" })));
    await expectRefused(
      "deps_manifest_invalid",
      install(pinned([{ name: "top", version: "1.0.0", edges: { leaf: "^1.0.0" } }, { name: "leaf", version: "1.0.0" }], { top: "1.0.0" })),
    );
    // The connector's own package.json may not float either.
    await expectRefused("deps_manifest_invalid", install(pinned([{ name: "top", version: "1.0.0" }], { top: "1.0.0" }, { declared: { top: "^1.0.0" } })));
    await expectRefused("deps_manifest_invalid", install(pinned([{ name: "top", version: "1.0.0" }], { top: "1.0.0" }, { declared: { top: "workspace:*" } })));
  });

  it("refuses a library that runs a script when it is installed, and never runs it", async () => {
    const marker = join(root, "ran");
    for (const hook of ["preinstall", "install", "postinstall"]) {
      const pkg = pinned([{ name: "top", version: "1.0.0", manifest: { scripts: { [hook]: `touch ${marker}` } } }], { top: "1.0.0" });
      const refused = await refusal(install(pkg));
      expect(refused.code).toBe("dependency_script");
      expect(refused.message).toContain(hook);
      expect(snapshot().filter((name) => name !== "active.json")).toEqual([]);
    }
    expect(existsSync(marker)).toBe(false);

    // A script that is not an install hook never runs either, and is not a reason to refuse.
    await install(pinned([{ name: "top", version: "1.0.0", manifest: { scripts: { test: `touch ${marker}`, prepare: `touch ${marker}` } } }], { top: "1.0.0" }));
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses a prebuilt native binary too, not only code to compile", async () => {
    const prebuilt = pinned([{ name: "top", version: "1.0.0", extra: [{ name: "package/build/Release/addon.node", data: "ELF" }] }], { top: "1.0.0" });
    const refused = await refusal(install(prebuilt));
    expect(refused.code).toBe("dependency_native");
    expect(refused.message).toContain("top@1.0.0");
    expect(snapshot()).toEqual([]);
  });

  it("refuses a library with native code to build", async () => {
    const gyp = pinned([{ name: "top", version: "1.0.0", extra: [{ name: "package/binding.gyp", data: "{}" }] }], { top: "1.0.0" });
    expect((await refusal(install(gyp))).code).toBe("dependency_native");
    const flagged = pinned([{ name: "top", version: "1.0.0", manifest: { gypfile: true } }], { top: "1.0.0" });
    await expectRefused("dependency_native", install(flagged));
  });

  it("refuses a connector with libraries and no manifest: it was published before this existed", async () => {
    const refused = await refusal(install(standard({ omitManifest: true })));
    expect(refused.code).toBe("deps_manifest_missing");
    expect(refused.message).toContain("top");
    expect(snapshot()).toEqual([]);
  });

  it("refuses a closure that does not cover what the connector declares", async () => {
    await expectRefused("deps_not_covered", install(standard({ declared: { top: "1.0.0", leaf: "1.0.0" } })));
    // Pinned, but at another version than the connector asks for.
    await expectRefused("deps_not_covered", install(standard({ declared: { top: "1.0.1" } })));
    // The reverse: a library the connector never declared.
    await expectRefused("deps_manifest_invalid", install(standard({ declared: {} })));
  });

  it("refuses a manifest written for another package, another version, or in another format", async () => {
    await expectRefused("deps_manifest_invalid", install(standard({ document: { package: "@pontix/adapter-other" } })));
    await expectRefused("deps_manifest_invalid", install(standard({ document: { version: "9.9.9" } })));
    await expectRefused("deps_manifest_invalid", install(standard({ document: { format: 2 } })));
    await expectRefused("deps_manifest_invalid", install(standard({ document: { dependencies: "none" } })));
  });

  it("refuses a closure with a dangling edge, an orphan, a duplicate, or a bad integrity", async () => {
    const pkg = standard();
    const document = JSON.parse((pkg.extraEntries?.[0] as TarEntry).data as string) as { dependencies: { name: string; version: string }[] };
    const without = (name: string, version: string): Package =>
      standard({ document: { dependencies: document.dependencies.filter((entry) => !(entry.name === name && entry.version === version)) } });
    await expectRefused("deps_manifest_invalid", install(without("leaf", "2.0.0")));
    await expectRefused("deps_manifest_invalid", install(standard({ document: { dependencies: [...document.dependencies, document.dependencies[0]] } })));
    await expectRefused("deps_manifest_invalid", install(standard({ entry: { leaf: { integrity: "sha1-abcdef" } } })));
    const orphan = pinned([{ name: "top", version: "1.0.0" }, { name: "stray", version: "1.0.0" }], { top: "1.0.0" });
    await expectRefused("deps_manifest_invalid", install(orphan));
  });

  it("refuses a name that could point out of node_modules, and core as a library", async () => {
    for (const name of ["../escape", "a/b/c", "@pontix/core", "UPPER", ""]) {
      await expectRefused("deps_manifest_invalid", install(pinned([{ name, version: "1.0.0" }], { [name]: "1.0.0" })));
    }
    const core = standard({ declared: { "@pontix/core": "0.5.2", top: "1.0.0" } });
    await expectRefused("deps_manifest_invalid", install(core));
  });

  it("fetches a library only from the registry's own origin", async () => {
    const pkg = standard({ entry: { top: { tarball: "https://evil.test/top-1.0.0.tgz" } } });
    const fake = registryFor(pkg);
    await expectRefused("deps_manifest_invalid", layer({ fetch: fake.fetch }).install(pkg));
    expect(fake.requests.some((url) => url.includes("evil.test"))).toBe(false);
    expect(fake.requests.some((url) => url.endsWith(".tgz"))).toBe(true);
    expect(fake.requests.filter((url) => url.endsWith(".tgz"))).toHaveLength(1);

    // A tarball URL on the registry's origin is used as the manifest names it.
    const named = standard({ entry: { top: { tarball: `${REGISTRY}/top/-/top-1.0.0.tgz` } } });
    await install(named);
    expect(activeJson()).toEqual({ telegram: "0.6.0" });
  });

  it("is refused, writing nothing, when any fetch fails", async () => {
    const pkg = standard();
    const real = registryFor(pkg).fetch;
    const failing = (suffix: string, fail: () => Promise<Response>): typeof fetch =>
      ((input: string | URL | Request, init?: RequestInit) => (String(input).endsWith(suffix) ? fail() : real(input, init))) as typeof fetch;

    await expectRefused("network", layer({ fetch: failing("/leaf-2.0.0.tgz", () => Promise.resolve(new Response("gone", { status: 404 }))) }).install(pkg));
    await expectRefused("network", layer({ fetch: failing("/mid-2.0.0.tgz", () => Promise.reject(new Error("socket hang up"))) }).install(pkg));
  });

  it("holds a library to the tarball size limit, and the closure to its size limit", async () => {
    const big = pinned([{ name: "top", version: "1.0.0", extra: [{ name: "package/blob.txt", data: randomBytes(30_000).toString("base64") }] }], { top: "1.0.0" });
    await expectRefused("too_large", install(big, { maxTarballBytes: 5_000 }));

    const many = Array.from({ length: 201 }, (_, index) => ({ name: `lib-${index}`, version: "1.0.0" }));
    const direct = Object.fromEntries(many.map((lib) => [lib.name, lib.version]));
    await expectRefused("too_large", install(pinned(many, direct)));
  });

  it("refuses a library whose package.json is not the one its entry names", async () => {
    const pkg = pinned([{ name: "top", version: "1.0.0", manifest: { name: "other" } }], { top: "1.0.0" });
    await expectRefused("invalid_package", install(pkg));
    const unsafeEntry = pinned([{ name: "top", version: "1.0.0", extra: [{ name: "package/../../escape.js", data: "x" }] }], { top: "1.0.0" });
    await expectRefused("unsafe_archive", install(unsafeEntry));
    const withModules = pinned([{ name: "top", version: "1.0.0", extra: [{ name: "package/node_modules/x/index.js", data: "x" }] }], { top: "1.0.0" });
    await expectRefused("unsafe_archive", install(withModules));
  });

  it("skips a library this platform cannot run when the edge to it is optional, however deep", async () => {
    const optional = pinned(
      [
        { name: "top", version: "1.0.0", edges: { mid: "1.0.0" } },
        { name: "mid", version: "1.0.0", optionalEdges: { fast: "1.0.0" } },
        { name: "fast", version: "1.0.0", edges: { helper: "1.0.0" } },
        { name: "helper", version: "1.0.0" },
      ],
      { top: "1.0.0" },
      { entry: { fast: { os: ["no-such-os"] } } },
    );
    const fake = registryFor(optional);
    await layer({ fetch: fake.fetch }).install(optional);
    // Neither the skipped package nor what only it needs is fetched.
    expect(fake.requests.some((url) => url.includes("fast") || url.includes("helper"))).toBe(false);
    expect(readdirSync(join(layerDir, "adapter-telegram@0.6.0", "node_modules", ".pontix-deps")).sort()).toEqual(["mid@1.0.0", "top@1.0.0"]);
  });

  it("refuses a library this platform cannot run when something requires it, at any depth", async () => {
    const entry = { fast: { os: ["no-such-os"] } };
    const direct = pinned(
      [
        { name: "top", version: "1.0.0", edges: { fast: "1.0.0" } },
        { name: "fast", version: "1.0.0" },
      ],
      { top: "1.0.0" },
      { entry },
    );
    const refused = await refusal(install(direct));
    expect(refused.code).toBe("deps_manifest_invalid");
    expect(refused.message).toContain("fast@1.0.0 is required");
    expect(snapshot()).toEqual([]);

    const deep = pinned(
      [
        { name: "top", version: "1.0.0", edges: { mid: "1.0.0" } },
        { name: "mid", version: "1.0.0", edges: { fast: "1.0.0" } },
        { name: "fast", version: "1.0.0" },
      ],
      { top: "1.0.0" },
      { entry },
    );
    await expectRefused("deps_manifest_invalid", install(deep));

    // Optional on one path does not excuse a required edge on another.
    const both = pinned(
      [
        { name: "top", version: "1.0.0", edges: { mid: "1.0.0" }, optionalEdges: { fast: "1.0.0" } },
        { name: "mid", version: "1.0.0", edges: { fast: "1.0.0" } },
        { name: "fast", version: "1.0.0" },
      ],
      { top: "1.0.0" },
      { entry },
    );
    await expectRefused("deps_manifest_invalid", install(both));
  });

  describe("libc restrictions", () => {
    const glibc = { os: "linux", cpu: "x64", libc: "glibc" } as const;
    const musl = { os: "linux", cpu: "x64", libc: "musl" } as const;
    const prebuilt = (libc: string[], optionalEdge: boolean): Package =>
      pinned(
        [
          { name: "top", version: "1.0.0", ...(optionalEdge ? { optionalEdges: { bin: "1.0.0" } } : { edges: { bin: "1.0.0" } }) },
          { name: "bin", version: "1.0.0" },
        ],
        { top: "1.0.0" },
        { entry: { bin: { os: ["linux"], libc } } },
      );

    it("installs an optional library built for this libc and skips the one built for the other", async () => {
      const wanted = registryFor(prebuilt(["glibc"], true));
      await layer({ fetch: wanted.fetch, platform: glibc }).install(prebuilt(["glibc"], true));
      expect(wanted.requests).toContain(`${REGISTRY}/bin/-/bin-1.0.0.tgz`);
      expect(readdirSync(join(layerDir, "adapter-telegram@0.6.0", "node_modules", ".pontix-deps")).sort()).toEqual(["bin@1.0.0", "top@1.0.0"]);
    });

    it("skips an optional library built for another libc", async () => {
      const other = registryFor(prebuilt(["musl"], true));
      await layer({ fetch: other.fetch, platform: glibc }).install(prebuilt(["musl"], true));
      expect(other.requests.some((url) => url.includes("/bin-1.0.0.tgz"))).toBe(false);
    });

    it("refuses a required library built for another libc", async () => {
      await expectRefused("deps_manifest_invalid", install(prebuilt(["musl"], false), { platform: glibc }));
      await expectRefused("deps_manifest_invalid", install(prebuilt(["glibc"], false), { platform: musl }));
    });

    it("ignores libc away from Linux", async () => {
      // No os restriction match is needed here: libc alone must not decide on a platform that has none.
      const pkg = pinned([{ name: "top", version: "1.0.0" }, { name: "bin", version: "1.0.0" }], { top: "1.0.0", bin: "1.0.0" }, { entry: { bin: { libc: ["musl"] } } });
      const registry = registryFor(pkg);
      await layer({ fetch: registry.fetch, platform: { os: "darwin", cpu: "arm64" } }).install(pkg);
      // The musl-only library is required here and still installed: away from Linux libc is not a mismatch.
      expect(registry.requests).toContain(`${REGISTRY}/bin/-/bin-1.0.0.tgz`);
      expect(activeJson()).toEqual({ telegram: "0.6.0" });
    });
  });

  it("tells glibc from musl the way the Node diagnostic report does", () => {
    const platform = currentPlatform();
    expect(platform.os).toBe(process.platform);
    if (process.platform === "linux") {
      const header = (process.report?.getReport() as { header: { glibcVersionRuntime?: string } }).header;
      expect(platform.libc).toBe(header.glibcVersionRuntime === undefined ? "musl" : "glibc");
    } else {
      expect(platform.libc).toBeUndefined();
    }
  });

  it("refuses an edge listed as both required and optional", async () => {
    const pkg = pinned(
      [
        { name: "top", version: "1.0.0", edges: { leaf: "1.0.0" }, optionalEdges: { leaf: "1.0.0" } },
        { name: "leaf", version: "1.0.0" },
      ],
      { top: "1.0.0" },
    );
    await expectRefused("deps_manifest_invalid", install(pkg));
  });

  it("installs a library whose name is an Object.prototype key, such as constructor", async () => {
    const pkg = pinned(
      [
        { name: "top", version: "1.0.0", optionalEdges: { constructor: "1.0.0" } },
        { name: "constructor", version: "1.0.0" },
      ],
      { top: "1.0.0" },
    );
    await install(pkg);
    expect(activeJson()).toEqual({ telegram: "0.6.0" });
  });

  it("skips an optional dependency this platform cannot run, as npm does, and still reuses the directory", async () => {
    const pkg = pinned(
      [
        { name: "top", version: "1.0.0" },
        { name: "fast", version: "1.0.0" },
      ],
      { top: "1.0.0", fast: "1.0.0" },
      { optionalNames: ["fast"], entry: { fast: { os: ["no-such-os"] } } },
    );
    const target = layer({ fetch: registryFor(pkg).fetch });
    await target.install(pkg);

    const directory = join(layerDir, "adapter-telegram@0.6.0");
    expect(readdirSync(join(directory, "node_modules")).sort()).toEqual([".pontix-deps", "@pontix", "top"]);
    expect(readdirSync(join(directory, "node_modules", ".pontix-deps"))).toEqual(["top@1.0.0"]);

    await target.uninstall("telegram");
    const again = registryFor(pkg);
    await layer({ fetch: again.fetch }).install(pkg);
    expect(again.requests.filter((url) => url.endsWith(".tgz"))).toEqual([]);
  });

  it("refuses a library the connector needs directly when this platform cannot run it", async () => {
    const needed = pinned([{ name: "fast", version: "1.0.0" }], { fast: "1.0.0" }, { entry: { fast: { cpu: ["no-such-cpu"] } } });
    await expectRefused("deps_manifest_invalid", install(needed, {}));
  });

  it("reuses a complete version directory without fetching a library, and rebuilds a broken one", async () => {
    const pkg = standard();
    const target = layer({ fetch: registryFor(pkg).fetch });
    await target.install(pkg);
    await target.uninstall("telegram");

    const again = registryFor(pkg);
    await layer({ fetch: again.fetch }).install(pkg);
    expect(again.requests.filter((url) => url.endsWith(".tgz"))).toEqual([]);
    expect(activeJson()).toEqual({ telegram: "0.6.0" });

    rmSync(join(layerDir, "adapter-telegram@0.6.0", "node_modules", "top"), { force: true });
    await layer({ fetch: again.fetch }).uninstall("telegram");
    const repaired = registryFor(pkg);
    await layer({ fetch: repaired.fetch }).install(pkg);
    expect(repaired.requests.filter((url) => url.endsWith(".tgz")).length).toBe(6);
    const directory = join(layerDir, "adapter-telegram@0.6.0");
    expect((createRequire(join(directory, "package.json"))("top") as { id: string }).id).toBe("top@1.0.0");
  });

  it("fetches again when a transitive package is missing from a version directory it would reuse", async () => {
    const pkg = standard();
    const target = layer({ fetch: registryFor(pkg).fetch });
    await target.install(pkg);
    await target.uninstall("telegram");

    const directory = join(layerDir, "adapter-telegram@0.6.0");
    // Top-level links and the connector's own files are intact; only a deep package is gone.
    rmSync(join(directory, "node_modules", ".pontix-deps", "leaf@2.0.0"), { recursive: true, force: true });

    const again = registryFor(pkg);
    await layer({ fetch: again.fetch }).install(pkg);

    expect(again.requests.filter((url) => url.endsWith(".tgz")).length).toBe(6);
    const resolved = createRequire(join(directory, "package.json"))("top") as { deps: { mid: { deps: { leaf: { id: string } } } } };
    expect(resolved.deps.mid.deps.leaf.id).toBe("leaf@2.0.0");
    expect(activeJson()).toEqual({ telegram: "0.6.0" });
  });

});

describe("uninstall", () => {
  const renfe = { id: "renfe", version: "0.2.0" };
  const lupa = { id: "lupa", version: "0.1.0" };

  it("drops a layer-only connector from active.json, keeps the others, and keeps its directory until cleanup", async () => {
    await layer({ fetch: registryFor(renfe).fetch }).install(renfe);
    await layer({ fetch: registryFor(lupa).fetch }).install(lupa);

    const result = await layer({ fetch: registryFor(renfe).fetch }).uninstall("renfe");

    expect(result).toEqual({ removed: "0.2.0" });
    expect(activeJson()).toEqual({ lupa: "0.1.0" });
    // A running server may still import from it: nothing is deleted now.
    expect(snapshot()).toEqual(["active.json", "adapter-lupa@0.1.0", "adapter-renfe@0.2.0"]);

    await layer({ fetch: registryFor(renfe).fetch }).cleanup();
    expect(snapshot()).toEqual(["active.json", "adapter-lupa@0.1.0"]);
  });

  it("can be undone by installing again, which reuses the directory that was kept", async () => {
    await layer({ fetch: registryFor(renfe).fetch }).install(renfe);
    await layer({ fetch: registryFor(renfe).fetch }).uninstall("renfe");
    const again = registryFor(renfe);

    await layer({ fetch: again.fetch }).install(renfe);

    expect(activeJson()).toEqual({ renfe: "0.2.0" });
    expect(again.requests.some((url) => url.endsWith(".tgz"))).toBe(false);
  });

  it("clears the kept previous version with it: the record at once, the files at the next start", async () => {
    await installEach("renfe", ["0.2.0", "0.3.0"]);
    await installEach("lupa", ["0.1.0", "0.2.0"]);
    expect(previousJson()).toEqual({ renfe: "0.2.0", lupa: "0.1.0" });

    await layer({ fetch: registryFor(renfe).fetch }).uninstall("renfe");

    expect(previousJson()).toEqual({ lupa: "0.1.0" });
    // Both directories stay for a server that may still be loading from them; the start's cleanup removes them.
    expect(existsSync(join(layerDir, "adapter-renfe@0.2.0"))).toBe(true);
    expect(existsSync(join(layerDir, "adapter-renfe@0.3.0"))).toBe(true);
    await expect(layer({ fetch: registryFor(renfe).fetch }).rollback("renfe")).rejects.toMatchObject({ code: "not_installed" });
    await layer({ fetch: registryFor(renfe).fetch }).cleanup();
    expect(existsSync(join(layerDir, "adapter-renfe@0.2.0"))).toBe(false);
    expect(existsSync(join(layerDir, "adapter-renfe@0.3.0"))).toBe(false);
    expect(existsSync(join(layerDir, "adapter-lupa@0.1.0"))).toBe(true);
  });

  it("refuses a connector the layer does not hold, and writes nothing", async () => {
    await expectRefused("not_installed", layer({ fetch: registryFor(renfe).fetch }).uninstall("renfe"));
    expect(existsSync(join(layerDir, "active.json"))).toBe(false);
  });

  it("refuses an id that is not a connector id", async () => {
    for (const id of ["../renfe", "Renfe", "", "a b"]) {
      await expectRefused("not_official", layer({ fetch: registryFor(renfe).fetch }).uninstall(id));
    }
  });

  it("never touches anything outside the layer", async () => {
    await layer({ fetch: registryFor(renfe).fetch }).install(renfe);
    const outside = join(root, "data", "keep.txt");
    writeFileSync(outside, "mine");

    await layer({ fetch: registryFor(renfe).fetch }).uninstall("renfe");
    await layer({ fetch: registryFor(renfe).fetch }).cleanup();

    expect(readFileSync(outside, "utf8")).toBe("mine");
  });
});

describe("cleanup", () => {
  it("deletes what neither active.json nor previous.json references, and what is not ours stays", async () => {
    await installEach("wallapop", ["0.5.0", "0.6.0"]);
    await installEach("telegram", ["0.5.0"]);
    // Leftovers: an old version directory and an interrupted install.
    mkdirSync(join(layerDir, "adapter-telegram@0.4.5"));
    mkdirSync(join(layerDir, ".tmp-deadbeef"));
    writeFileSync(join(layerDir, "notes.txt"), "not ours");

    const result = await layer({ fetch: registryFor({ id: "x", version: "1.0.0" }).fetch }).cleanup();

    expect([...result.removed].sort()).toEqual([".tmp-deadbeef", "adapter-telegram@0.4.5"]);
    expect(activeJson()).toEqual({ telegram: "0.5.0", wallapop: "0.6.0" });
    expect(snapshot()).toEqual(["active.json", "adapter-telegram@0.5.0", "adapter-wallapop@0.5.0", "adapter-wallapop@0.6.0", "notes.txt", "previous.json"]);
  });

  it("keeps the kept previous version's files, so going back works after a restart", async () => {
    await installEach("wallapop", ["0.5.0", "0.6.0"]);

    await layer({ fetch: registryFor({ id: "x", version: "1.0.0" }).fetch }).cleanup();

    await expect(layer({ fetch: registryFor({ id: "x", version: "1.0.0" }).fetch }).rollback("wallapop")).resolves.toMatchObject({ to: "0.5.0" });
  });

  it("leaves active.json untouched", async () => {
    const pkg = { id: "wallapop", version: "0.6.0" };
    await layer({ fetch: registryFor(pkg).fetch }).install(pkg);
    const before = readFileSync(join(layerDir, "active.json"), "utf8");

    const result = await layer({ fetch: registryFor(pkg).fetch }).cleanup();

    expect(result).toEqual({ removed: [] });
    expect(readFileSync(join(layerDir, "active.json"), "utf8")).toBe(before);
  });

  it("is harmless on a layer that does not exist", async () => {
    await expect(layer({ fetch: registryFor({ id: "x", version: "1.0.0" }).fetch }).cleanup()).resolves.toEqual({ removed: [] });
  });
});

describe("satisfiesRange", () => {
  it.each([
    ["0.5.2", "^0.5.0", true],
    ["0.6.0", "^0.5.0", false],
    ["0.4.9", "^0.5.0", false],
    ["1.4.0", "^1.2.3", true],
    ["2.0.0", "^1.2.3", false],
    ["0.0.3", "^0.0.3", true],
    ["0.0.4", "^0.0.3", false],
    ["1.2.9", "~1.2.3", true],
    ["1.3.0", "~1.2.3", false],
    ["1.2.3", "1.2.3", true],
    ["1.2.4", "1.2.3", false],
    ["1.5.0", ">=1.2.0 <2.0.0", true],
    ["2.0.0", ">=1.2.0 <2.0.0", false],
    ["0.5.0", "^0.4.0 || ^0.5.0", true],
    ["0.5.0-rc.1", "^0.5.0", false],
    ["0.5.0", "*", false],
    ["0.5.0", "latest", false],
    ["0.5.0", "", false],
  ])("%s against %j is %s", (version, range, expected) => {
    expect(satisfiesRange(version, range)).toBe(expected);
  });
});

describe("switches and paths", () => {
  it("is on in a container unless PONTIX_PANEL_MODULE_UPDATES is false", () => {
    expect(moduleUpdatesEnabled(true, {})).toBe(true);
    expect(moduleUpdatesEnabled(true, { PONTIX_PANEL_MODULE_UPDATES: "true" })).toBe(true);
    expect(moduleUpdatesEnabled(true, { PONTIX_PANEL_MODULE_UPDATES: "false" })).toBe(false);
    expect(moduleUpdatesEnabled(true, { PONTIX_PANEL_MODULE_UPDATES: " FALSE " })).toBe(false);
  });

  it("is off outside a container", () => {
    expect(moduleUpdatesEnabled(false, {})).toBe(false);
  });

  it("finds the layer where the CLI does", () => {
    expect(moduleLayerDir({ PONTIX_DATA_DIR: "/data" })).toBe("/data/modules");
    expect(moduleLayerDir({ PONTIX_DATA_DIR: "/data", PONTIX_MODULES_DIR: "/m" })).toBe("/m");
    expect(moduleLayerDir({})).toBeUndefined();
  });
});

describe("sigstoreVerifier error mapping (offline, fake sigstore)", () => {
  class FakePolicyError extends Error {}
  class FakeTUFError extends Error {}

  const withModule = (verify: () => Promise<unknown>, extra: Record<string, unknown> = {}): ProvenanceVerifier =>
    sigstoreVerifier(join(root, "tuf"), () =>
      Promise.resolve({ verify, PolicyError: FakePolicyError, TUFError: FakeTUFError, ...extra }),
    );

  it("passes the pinned issuer and identity to sigstore", async () => {
    let received: Record<string, unknown> | undefined;
    const verifier = sigstoreVerifier(join(root, "tuf"), () =>
      Promise.resolve({
        verify: (_bundle: never, options: Record<string, unknown>) => {
          received = options;
          return Promise.resolve();
        },
      }),
    );
    await verifier.verify({});
    expect(received).toMatchObject({ certificateIdentityURI: CERTIFICATE_IDENTITY, tufCachePath: join(root, "tuf") });
  });

  it.each<[string, () => Promise<unknown>, RefusalCode]>([
    ["a policy error is another signer", () => Promise.reject(new FakePolicyError("x")), "identity_mismatch"],
    ["a TUF error is the trust roots being unreachable", () => Promise.reject(new FakeTUFError("x")), "network"],
    ["an unwritable cache is io", () => Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" })), "io"],
    ["a read-only filesystem is io", () => Promise.reject(Object.assign(new Error("ro"), { code: "EROFS" })), "io"],
    [
      "a missing cache directory wrapped in a TUF error is io",
      () => Promise.reject(Object.assign(new FakeTUFError("wrapped"), { cause: Object.assign(new Error("gone"), { code: "ENOENT" }) })),
      "io",
    ],
    ["anything else is an invalid provenance", () => Promise.reject(new Error("bad signature")), "provenance_invalid"],
  ])("%s", async (_name, verify, code) => {
    expect((await refusal(withModule(verify).verify({}))).code).toBe(code);
  });

  it("does not throw a TypeError when the package lacks its error classes", async () => {
    const verifier = withModule(() => Promise.reject(new Error("bad")), { PolicyError: undefined, TUFError: undefined });
    expect((await refusal(verifier.verify({}))).code).toBe("provenance_invalid");
  });

  it("refuses with verifier_unavailable when the package cannot be imported", async () => {
    const verifier = sigstoreVerifier(join(root, "tuf"), () => Promise.reject(new Error("Cannot find package 'sigstore'")));
    expect((await refusal(verifier.verify({}))).code).toBe("verifier_unavailable");
  });

  it("refuses with io when the cache directory cannot be created", async () => {
    writeFileSync(join(root, "a-file"), "x");
    const verifier = sigstoreVerifier(join(root, "a-file", "tuf"), () => Promise.resolve({ verify: () => Promise.resolve() }));
    expect((await refusal(verifier.verify({}))).code).toBe("io");
  });
});

// The real `sigstore.verify` needs the Sigstore trust root, fetched through TUF on
// first use, so it cannot run offline. It is opt-in: PONTIX_TEST_NETWORK=1 verifies
// the recorded wallapop 0.5.0 bundle against the live trust root.
describe.skipIf(process.env["PONTIX_TEST_NETWORK"] !== "1")("sigstore (network)", () => {
  it("verifies the recorded real bundle and rejects a tampered one", async () => {
    const attestations = JSON.parse(fixture("attestations.json").toString("utf8")) as {
      attestations: { predicateType: string; bundle: { dsseEnvelope: { payload: string } } }[];
    };
    const entry = attestations.attestations.find((candidate) => candidate.predicateType === "https://slsa.dev/provenance/v1");
    const verifier = sigstoreVerifier(join(root, "tuf"));

    await expect(verifier.verify(entry?.bundle)).resolves.toBeUndefined();

    const forged = structuredClone(entry?.bundle) as { dsseEnvelope: { payload: string } };
    forged.dsseEnvelope.payload = Buffer.from(JSON.stringify({ forged: true })).toString("base64");
    await expect(verifier.verify(forged)).rejects.toBeInstanceOf(LayerRefusal);
  }, 60_000);
});
