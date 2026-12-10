import { createCipheriv, createHash, createHmac, pbkdf2Sync } from "node:crypto";
import { createRequire } from "node:module";
import { type AddressInfo, createServer } from "node:net";
import { deflateSync, gzipSync } from "node:zlib";
import { SIMD_AVAILABLE } from "@mtcute/wasm";
import { describe, expect, it } from "vitest";
import { NodeCryptoProvider, TcpTransport } from "./node-runtime.js";

const hex = (s: string): Uint8Array => Buffer.from(s, "hex");
const text = (s: string): Uint8Array => Buffer.from(s);

async function provider(): Promise<NodeCryptoProvider> {
  const crypto = new NodeCryptoProvider();
  await crypto.initialize();
  return crypto;
}

describe("the wasm file", () => {
  // Resolved from the package directory, which is where `src` and the built
  // `dist` both look it up: the same node_modules, the same exports map.
  const fromPackage = createRequire(new URL("../package.json", import.meta.url));

  it.each(["mtcute.wasm", "mtcute-simd.wasm"])("resolves %s through the pinned package's exports map", (file) => {
    expect(fromPackage.resolve(`@mtcute/wasm/${file}`).endsWith(file)).toBe(true);
  });

  it("initializes with the variant this machine selects", async () => {
    expect(typeof SIMD_AVAILABLE).toBe("boolean");
    await expect(new NodeCryptoProvider().initialize()).resolves.toBeUndefined();
  });
});

describe("AES-CTR", () => {
  // NIST SP 800-38A, F.5.1 (128 bit) and F.5.5 (256 bit).
  const iv = hex("f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff");
  const plain = hex("6bc1bee22e409f96e93d7e117393172a");

  it("matches the NIST vector for a 128-bit key", async () => {
    const ctr = (await provider()).createAesCtr(hex("2b7e151628aed2a6abf7158809cf4f3c"), iv);
    expect(Buffer.from(ctr.process(plain)).toString("hex")).toBe("874d6191b620e3261bef6864990db6ce");
  });

  it("matches the NIST vector for a 256-bit key", async () => {
    const key = hex("603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4");
    const ctr = (await provider()).createAesCtr(key, iv);
    expect(Buffer.from(ctr.process(plain)).toString("hex")).toBe("601ec313775789a5b7a7f504bbf3d228");
  });
});

describe("AES-IGE (wasm)", () => {
  const key = Buffer.alloc(32, 7);
  const iv = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
  const data = Buffer.from(Array.from({ length: 64 }, (_, i) => (i * 5) & 255));

  // IGE built from plain AES-ECB, independent of the wasm code under test:
  // c_i = E(p_i ^ c_{i-1}) ^ p_{i-1}, starting from c_0 = iv[0..16], p_0 = iv[16..32].
  function referenceEncrypt(): Buffer {
    const ecb = createCipheriv("aes-256-ecb", key, null).setAutoPadding(false);
    let prevC: Buffer = iv.subarray(0, 16);
    let prevP: Buffer = iv.subarray(16, 32);
    const out: Buffer[] = [];
    for (let i = 0; i < data.length; i += 16) {
      const p = data.subarray(i, i + 16);
      const x = Buffer.from(p.map((b, j) => b ^ (prevC[j] ?? 0)));
      const c = Buffer.from(ecb.update(x).map((b, j) => b ^ (prevP[j] ?? 0)));
      out.push(c);
      prevC = c;
      prevP = p;
    }
    return Buffer.concat(out);
  }

  it("encrypts like the AES-ECB reference construction", async () => {
    const ige = (await provider()).createAesIge(key, iv);
    expect(Buffer.from(ige.encrypt(data))).toEqual(referenceEncrypt());
  });

  it("decrypts what it encrypts", async () => {
    const ige = (await provider()).createAesIge(key, iv);
    expect(Buffer.from(ige.decrypt(ige.encrypt(data)))).toEqual(data);
  });
});

describe("hashes and key derivation", () => {
  const crypto = new NodeCryptoProvider();

  it("computes SHA-1, SHA-256 and HMAC-SHA256 like node:crypto", () => {
    const data = text("pontix");
    expect(Buffer.from(crypto.sha1(data))).toEqual(createHash("sha1").update(data).digest());
    expect(Buffer.from(crypto.sha256(data))).toEqual(createHash("sha256").update(data).digest());
    expect(Buffer.from(crypto.hmacSha256(data, text("key")))).toEqual(
      createHmac("sha256", "key").update(data).digest(),
    );
  });

  it("matches the known SHA-1 of abc", () => {
    expect(Buffer.from(crypto.sha1(text("abc"))).toString("hex")).toBe("a9993e364706816aba3e25717850c26c9cd0d89d");
  });

  it("derives PBKDF2 like node:crypto, with its defaults of 64 bytes and sha512", async () => {
    const out = await crypto.pbkdf2(text("pw"), text("salt"), 10);
    expect(Buffer.from(out)).toEqual(pbkdf2Sync("pw", "salt", 10, 64, "sha512"));
    expect(out).toHaveLength(64);
    expect(Buffer.from(await crypto.pbkdf2(text("pw"), text("salt"), 10, 32, "sha256"))).toEqual(
      pbkdf2Sync("pw", "salt", 10, 32, "sha256"),
    );
  });

  it("fills a buffer with random bytes", () => {
    const buf = new Uint8Array(32);
    crypto.randomFill(buf);
    expect(buf.some((b) => b !== 0)).toBe(true);
  });
});

describe("compression", () => {
  const crypto = new NodeCryptoProvider();
  const data = Buffer.alloc(4096, "pontix ");

  it("gzips within the limit and gunzips back", () => {
    expect(crypto.gzip(data, 10_000)).not.toBeNull();
    expect(Buffer.from(crypto.gunzip(gzipSync(data)))).toEqual(data);
  });

  it("returns null when the gzip output would pass the size limit", () => {
    const noise = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7919) & 255));
    expect(crypto.gzip(noise, 8)).toBeNull();
  });

  it("inflates within the limit and throws past it", () => {
    const packed = deflateSync(data);
    expect(Buffer.from(crypto.inflate(packed, 10_000))).toEqual(data);
    expect(() => crypto.inflate(packed, 16)).toThrow();
  });
});

describe("TcpTransport", () => {
  it("opens a TCP connection to the datacenter address and offers the intermediate codec", async () => {
    const server = createServer();
    const accepted = new Promise<void>((resolve) => {
      server.once("connection", (socket) => {
        socket.destroy();
        resolve();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const transport = new TcpTransport();
      const conn = await transport.connect({ ipAddress: "127.0.0.1", port: (server.address() as AddressInfo).port });
      await accepted;
      conn.close();
      expect(transport.packetCodec().constructor.name).toBe("IntermediatePacketCodec");
    } finally {
      server.close();
    }
  });
});
