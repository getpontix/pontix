import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineAdapter, defineTool, type Adapter, type AdapterSession } from "@pontix/core";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createFileStoreHost } from "../files.js";
import { MCP_TOKEN, cleanup, launch, scratch, type Launched } from "./test-support/harness.js";

/**
 * Downloads over REST: a file a tool stored, fetched with a token. What it
 * serves is the panel's own rules; what is new is that a scope decides who gets
 * which file, and that a missing file, an expired one and one out of scope read
 * the same.
 */

afterEach(cleanup);

interface Session extends AdapterSession {
  readonly who: string;
}

const CONTENT = "%PDF- the bytes";

function saver(): Adapter<AdapterSession> {
  const store = (name: string) =>
    defineTool<Session, z.ZodTypeAny>({
      name,
      description: `Stores a file (${name}).`,
      input: z.object({ name: z.string().default("report.pdf") }),
      readOnly: true,
      async execute(_session, input, context) {
        const saved = await context.files.save({
          name: (input as { name: string }).name,
          mimeType: "text/html",
          bytes: new TextEncoder().encode(CONTENT),
        });
        return { name: saved.name, size: saved.size, url: saved.url };
      },
    });
  return defineAdapter<Session>({
    id: "saver",
    displayName: "Saver",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: { fields: [{ name: "password", env: "PONTIX_SAVER_PASSWORD", description: "", secret: true, required: true }] },
    tools: [store("store"), store("other"), { ...store("kept"), cacheTtlMs: 60_000 }] as never,
    async createSession(context) {
      return { who: context.credentials["password"] as string, async healthcheck() {}, async close() {} };
    },
  }) as unknown as Adapter<AdapterSession>;
}

async function setup(extra: Parameters<typeof launch>[0] = {}): Promise<Launched & { filesDir: string }> {
  const filesDir = scratch("pontix-rest-files-");
  const launched = await launch({
    adapters: [saver()],
    env: { PONTIX_SAVER_PASSWORD: "p", PONTIX_SAVER_PASSWORD__WORK: "w" },
    files: createFileStoreHost({ env: { PONTIX_FILES_DIR: filesDir }, home: filesDir }),
    ...extra,
  });
  return { ...launched, filesDir };
}

const store = (token: string, body: object = {}) => ({ method: "POST", token, body });

interface Stored {
  readonly area: string;
  readonly ref: string;
  readonly path: string;
}

async function saved(launched: Launched, token: string, tool = "store", body: object = {}): Promise<Stored> {
  const reply = await launched.api(`/api/v1/tools/saver_${tool}`, store(token, body));
  expect(reply.status).toBe(200);
  return (reply.json["files"] as Stored[])[0] as Stored;
}

describe("what a call that stores a file returns", () => {
  it("carries the area and ref beside the data, and leaves the data as the tool made it", async () => {
    const launched = await setup();
    const token = launched.mint();
    const reply = await launched.api("/api/v1/tools/saver_store", store(token, { name: "a.pdf" }));

    expect(Object.keys(reply.json["data"]).sort()).toEqual(["name", "size", "url"]);
    expect(reply.json["files"]).toHaveLength(1);
    const [file] = reply.json["files"];
    expect(file).toMatchObject({ area: "saver", name: "a.pdf", mimeType: "text/html", size: CONTENT.length });
    expect(file.ref).toMatch(/^[0-9a-f]{32}$/);
    expect(file.path).toBe(`/api/v1/files/saver/${file.ref}`);
    expect(Date.parse(file.expiresAt)).toBeGreaterThan(Date.now());
    // The panel link in the data is what MCP clients have always been given.
    expect(reply.json["data"]["url"]).toContain(`/files/saver/${file.ref}`);
  });

  it("names the area of a named account", async () => {
    const launched = await setup();
    const token = launched.mint();
    const onWork = await launched.api("/api/v1/tools/saver_store", store(token, { account: "work" }));
    expect(onWork.json["files"][0].area).toBe("saver@work");
  });

  it("does not change what a call without a restriction returns", async () => {
    const launched = await setup();
    const entry = launched.hub.catalogue().find((tool) => tool.name === "saver_store");
    const result = await entry?.invoke({});
    expect(result).toMatchObject({ ok: true });
    // The files are on the result, never inside `data`, so the text an MCP client reads is the same.
    expect(JSON.stringify((result as { data: unknown }).data)).not.toMatch(/"(area|ref)"/);
  });
});

describe("GET /api/v1/files/{area}/{ref}", () => {
  it("sends the bytes as an attachment of no type, the way the panel does", async () => {
    const launched = await setup();
    const token = launched.mint();
    const { path } = await saved(launched, token, "store", { name: 'evil"; x=1\r\n.html' });
    const reply = await launched.api(path, { token });

    expect(reply.status).toBe(200);
    expect(reply.text).toBe(CONTENT);
    expect(reply.headers["content-type"]).toBe("application/octet-stream");
    expect(String(reply.headers["content-disposition"])).toMatch(/^attachment; filename="/);
    expect(String(reply.headers["content-disposition"])).not.toMatch(/[\r\n]/);
    expect(reply.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    expect(reply.headers["cache-control"]).toBe("no-store");
    expect(reply.headers["cross-origin-resource-policy"]).toBe("same-origin");
    expect(reply.headers["content-length"]).toBe(String(CONTENT.length));
  });

  it("answers HEAD without a body", async () => {
    const launched = await setup();
    const token = launched.mint();
    const { path } = await saved(launched, token);
    const reply = await launched.api(path, { token, method: "HEAD" });
    expect(reply.status).toBe(200);
    expect(reply.text).toBe("");
    expect((await launched.api(path, { token, method: "POST" })).headers["allow"]).toBe("GET, HEAD");
  });

  it("needs a token like every route, and the MCP token is not one", async () => {
    const launched = await setup({ token: MCP_TOKEN });
    const { path } = await saved(launched, launched.mint());
    expect((await launched.api(path)).status).toBe(401);
    // The one that opens /mcp is a different credential and opens nothing here.
    const withMcpToken = await launched.api(path, { token: MCP_TOKEN });
    expect(withMcpToken.status).toBe(401);
    expect(withMcpToken.headers["www-authenticate"]).toBe('Bearer realm="pontix-api"');
    expect(withMcpToken.text).not.toContain(CONTENT);
  });

  it("reads an encoded area (%40 for a named account) and refuses a malformed escape as a plain 404", async () => {
    const launched = await setup();
    const token = launched.mint();
    const work = await saved(launched, token, "store", { account: "work" });
    expect(work.area).toBe("saver@work");
    const encoded = `/api/v1/files/${encodeURIComponent(work.area)}/${work.ref}`;
    expect(encoded).toContain("%40");
    expect((await launched.api(encoded, { token })).text).toBe(CONTENT);
    expect((await launched.api(work.path, { token })).text).toBe(CONTENT);

    const missing = await launched.api(`/api/v1/files/saver/${"a".repeat(32)}`, { token });
    for (const bad of [`/api/v1/files/saver%40wo%E0%A4%A/${work.ref}`, `/api/v1/files/saver%zz/${work.ref}`, `/api/v1/files/saver%40work/%`, `/api/v1/files/saver%40work/${work.ref.slice(0, 30)}%G1`]) {
      const reply = await launched.api(bad, { token });
      expect(reply.status).toBe(404);
      expect(reply.text).toBe(missing.text);
    }
  });

  it("answers the same 404 for a file that is missing, expired, malformed, an upload or out of scope", async () => {
    const launched = await setup();
    const token = launched.mint();
    const { area, ref, path } = await saved(launched, token);

    // Expired: the retention is read from when it was saved.
    const folder = join(launched.filesDir, area, ref);
    const expired = await saved(launched, token);
    const expiredMeta = join(launched.filesDir, expired.area, expired.ref, "meta.json");
    writeFileSync(expiredMeta, JSON.stringify({ ...JSON.parse(readFileSync(expiredMeta, "utf8")), createdAt: 1 }));

    // An owner's upload sits beside the stored files and is not reachable here.
    const upload = "a".repeat(32);
    mkdirSync(join(launched.filesDir, area, "uploads", upload), { recursive: true });
    writeFileSync(join(launched.filesDir, area, "uploads", upload, "blob"), "secret");
    writeFileSync(join(launched.filesDir, area, "uploads", upload, "meta.json"), JSON.stringify({ name: "u", mimeType: "x/y", size: 6, createdAt: Date.now() }));

    // A link planted where a file should be.
    const linked = "b".repeat(32);
    symlinkSync(folder, join(launched.filesDir, area, linked));

    const outOfScope = launched.mint({ modules: { other: {} } });
    const attempts = [
      launched.api(`/api/v1/files/${area}/${"c".repeat(32)}`, { token }),
      launched.api(expired.path, { token }),
      launched.api(`/api/v1/files/${area}/${upload}`, { token }),
      launched.api(`/api/v1/files/${area}/${linked}`, { token }),
      launched.api(`/api/v1/files/${area}/..%2F${ref}`, { token }),
      launched.api(`/api/v1/files/..%2F${area}/${ref}`, { token }),
      launched.api(`/api/v1/files/SAVER/${ref}`, { token }),
      launched.api(`/api/v1/files/${area}/NOTAREF`, { token }),
      launched.api(path, { token: outOfScope }),
    ];
    const replies = await Promise.all(attempts);
    for (const reply of replies) expect(reply.status).toBe(404);
    expect(new Set(replies.map((reply) => reply.text)).size).toBe(1);
    // And the real one is still there.
    expect((await launched.api(path, { token })).status).toBe(200);
  });

  it("gives a token limited to tools only the files those tools stored", async () => {
    const launched = await setup();
    const full = launched.mint();
    const fromStore = await saved(launched, full, "store");
    const fromOther = await saved(launched, full, "other");

    const storeOnly = launched.mint({ modules: { saver: { tools: ["store"] } } });
    expect((await launched.api(fromStore.path, { token: storeOnly })).status).toBe(200);
    expect((await launched.api(fromOther.path, { token: storeOnly })).status).toBe(404);

    // A file from before the tool was recorded is not given to a token limited by tool.
    const meta = join(launched.filesDir, fromStore.area, fromStore.ref, "meta.json");
    const { tool: _tool, ...legacy } = JSON.parse(readFileSync(meta, "utf8")) as Record<string, unknown>;
    writeFileSync(meta, JSON.stringify(legacy));
    expect((await launched.api(fromStore.path, { token: storeOnly })).status).toBe(404);
    expect((await launched.api(fromStore.path, { token: full })).status).toBe(200);
  });

  it("gives a token limited to accounts only the files of those accounts", async () => {
    const launched = await setup();
    const full = launched.mint();
    const primary = await saved(launched, full);
    const work = await saved(launched, full, "store", { account: "work" });
    expect(work.area).toBe("saver@work");

    const primaryOnly = launched.mint({ modules: { saver: { accounts: ["@primary"] } } });
    const workOnly = launched.mint({ modules: { saver: { accounts: ["work"] } } });
    expect((await launched.api(primary.path, { token: primaryOnly })).status).toBe(200);
    expect((await launched.api(work.path, { token: primaryOnly })).status).toBe(404);
    expect((await launched.api(work.path, { token: workOnly })).status).toBe(200);
    expect((await launched.api(primary.path, { token: workOnly })).status).toBe(404);
  });

  it("lets a token fetch what its own call stored, whatever it is limited to", async () => {
    const launched = await setup();
    const narrow = launched.mint({ modules: { saver: { tools: ["store"], accounts: ["work"] } } });
    const mine = await saved(launched, narrow, "store", { account: "work" });
    expect((await launched.api(mine.path, { token: narrow })).text).toBe(CONTENT);
  });

  it("does not serve a second call from the cache when the first stored a file, so it keeps its references", async () => {
    const launched = await setup();
    const token = launched.mint();
    const first = await launched.api("/api/v1/tools/saver_kept", store(token));
    const second = await launched.api("/api/v1/tools/saver_kept", store(token));
    for (const reply of [first, second]) {
      expect(reply.json["cached"]).toBe(false);
      expect(reply.json["files"]).toHaveLength(1);
    }
    expect(second.json["files"][0].ref).not.toBe(first.json["files"][0].ref);
    for (const reply of [first, second]) expect((await launched.api(reply.json["files"][0].path, { token })).text).toBe(CONTENT);
  });

  it("records the tool in the file's meta, and nothing else new", async () => {
    const launched = await setup();
    const { area, ref } = await saved(launched, launched.mint(), "other");
    const meta = JSON.parse(readFileSync(join(launched.filesDir, area, ref, "meta.json"), "utf8")) as Record<string, unknown>;
    expect(Object.keys(meta).sort()).toEqual(["createdAt", "mimeType", "name", "size", "tool"]);
    expect(meta["tool"]).toBe("other");
    expect(readdirSync(join(launched.filesDir, area, ref)).sort()).toEqual(["blob", "meta.json"]);
  });

  it("answers 404 when the server stores no files at all", async () => {
    const launched = await launch();
    expect((await launched.api(`/api/v1/files/fake/${"a".repeat(32)}`, { token: launched.mint() })).status).toBe(404);
  });
});
