/**
 * The Node pieces `@mtcute/core` needs to run: a TCP transport, a crypto
 * provider and a platform. This is what `@mtcute/node` adds on top of core,
 * minus what it would drag in: that package hard-depends on `better-sqlite3`
 * (a native module with an install script) for a storage this adapter never
 * uses, because every client here runs on `MemoryStorage`.
 *
 * Ported from `@mtcute/node` 0.32.8 (`client.js`, `utils/platform.js`,
 * `utils/tcp.js`, `utils/crypto.js`, `utils/logging.js`),
 * MIT licence, Copyright 2023 alina sireneva. Left out on purpose: SQLite
 * storage, readline input, file download helpers, proxies and upload
 * normalization, none of which a read-only client with in-memory state uses.
 */
import { createCipheriv, createHash, createHmac, pbkdf2, randomFillSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import * as os from "node:os";
import { deflateSync, gunzipSync, inflateSync } from "node:zlib";
import { connectTcp } from "@fuman/node";
import { IntermediatePacketCodec } from "@mtcute/core";
import { TelegramClient as CoreTelegramClient } from "@mtcute/core/client.js";
import { BaseCryptoProvider } from "@mtcute/core/utils.js";
import { ige256Decrypt, ige256Encrypt, initSync, SIMD_AVAILABLE } from "@mtcute/wasm";

export { MemoryStorage, tl } from "@mtcute/core";

export class TcpTransport {
  async connect(dc: { ipAddress: string; port: number }, abortSignal?: AbortSignal) {
    const conn = await connectTcp({ address: dc.ipAddress, port: dc.port }, abortSignal);
    conn.setNoDelay(true);
    conn.setKeepAlive(true);
    return conn;
  }

  packetCodec() {
    return new IntermediatePacketCodec();
  }
}

export class NodeCryptoProvider extends BaseCryptoProvider {
  createAesCtr(key: Uint8Array, iv: Uint8Array) {
    const cipher = createCipheriv(`aes-${key.length * 8}-ctr`, key, iv);
    return { process: (data: Uint8Array) => cipher.update(data) };
  }

  pbkdf2(password: Uint8Array, salt: Uint8Array, iterations: number, keylen = 64, algo = "sha512") {
    return new Promise<Uint8Array>((resolve, reject) =>
      pbkdf2(password, salt, iterations, keylen, algo, (err, buf) => (err === null ? resolve(buf) : reject(err))),
    );
  }

  sha1(data: Uint8Array) {
    return createHash("sha1").update(data).digest();
  }

  sha256(data: Uint8Array) {
    return createHash("sha256").update(data).digest();
  }

  hmacSha256(data: Uint8Array, key: Uint8Array) {
    return createHmac("sha256", key).update(data).digest();
  }

  gzip(data: Uint8Array, maxSize: number) {
    try {
      return deflateSync(data, { maxOutputLength: maxSize });
    } catch (e) {
      if ((e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") return null;
      throw e;
    }
  }

  gunzip(data: Uint8Array) {
    return gunzipSync(data);
  }

  inflate(data: Uint8Array, maxSize?: number) {
    return inflateSync(data, { maxOutputLength: maxSize });
  }

  randomFill(buf: Uint8Array) {
    randomFillSync(buf);
  }

  async initialize() {
    const file = SIMD_AVAILABLE ? "mtcute-simd.wasm" : "mtcute.wasm";
    const wasmFile = createRequire(import.meta.url).resolve(`@mtcute/wasm/${file}`);
    initSync(await readFile(wasmFile));
  }

  createAesIge(key: Uint8Array, iv: Uint8Array) {
    return {
      encrypt: (data: Uint8Array) => ige256Encrypt(data, key, iv),
      decrypt: (data: Uint8Array) => ige256Decrypt(data, key, iv),
    };
  }
}

/**
 * Deliberately not the upstream exit hook. `@mtcute/node` listens process-wide
 * for `beforeExit`, SIGINT, SIGTERM and `exit`, runs its callbacks and then
 * re-raises the signal with `process.kill`. Inside `pontix serve` the host
 * handles SIGTERM itself (`once`, then a bounded graceful close); the re-raised
 * signal arrives after that listener is spent and kills the process while the
 * close is still running. The session is closed on module shutdown instead
 * (`session.close` -> `port.close` -> `client.destroy`), so nothing here
 * registers a listener.
 */
const beforeExit = (_fn: () => void): (() => void) => () => undefined;

const isTty = Boolean(process.stdout?.isTTY);
const LEVEL_NAMES = isTty
  ? ["", "\x1B[31mERR\x1B[0m", "\x1B[33mWRN\x1B[0m", "\x1B[34mINF\x1B[0m", "\x1B[36mDBG\x1B[0m", "\x1B[35mVRB\x1B[0m"]
  : ["", "ERR", "WRN", "INF", "DBG", "VRB"];
const TAG_COLORS = [6, 2, 3, 4, 5, 1].map((i) => `\x1B[3${i};1m`);

function log(color: number, level: number, tag: string, fmt: string, args: unknown[]): void {
  const stamp = new Date().toISOString();
  if (isTty) console.log(`%s [%s] [%s%s\x1B[0m] ${fmt}`, stamp, LEVEL_NAMES[level], TAG_COLORS[color], tag, ...args);
  else console.log(`%s [%s] [%s] ${fmt}`, stamp, LEVEL_NAMES[level], tag, ...args);
}

const platform = {
  beforeExit,
  log,
  getDeviceModel: () => `Node.js/${process.version} (${os.type()} ${os.arch()})`,
  getDefaultLogLevel: () => {
    const level = Number.parseInt(process.env["MTCUTE_LOG_LEVEL"] ?? "");
    return Number.isNaN(level) ? null : level;
  },
};

type CoreOptions = ConstructorParameters<typeof CoreTelegramClient>[0];
type Options = Omit<Extract<CoreOptions, { apiId: number }>, "crypto" | "transport" | "platform">;

/** The core client wired to Node: TCP, `node:crypto` plus wasm, and the Node platform. */
export class TelegramClient extends CoreTelegramClient {
  constructor(options: Options) {
    super({ crypto: new NodeCryptoProvider(), transport: new TcpTransport(), platform, ...options });
  }
}
