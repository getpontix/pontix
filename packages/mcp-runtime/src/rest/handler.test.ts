import { createServer, request as httpRequest, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "@pontix/core";
import { ApiTokenStore } from "@pontix/core";
import { afterEach, describe, expect, it } from "vitest";
import type { CatalogueTool } from "../engine/index.js";
import { createRestHandler } from "./handler.js";

/** The handler on its own, with a catalogue entry that misbehaves the way the engine never should. */

const servers: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const entry: CatalogueTool = {
  name: "x_boom",
  source: "connector",
  moduleId: "x",
  toolName: "boom",
  description: "Throws.",
  readOnly: true,
  inputJsonSchema: { type: "object" },
  invoke: () => {
    throw new TypeError('cannot read "secret-input-value" of undefined');
  },
};

describe("an unexpected exception from a call", () => {
  it("is logged with the tool and the token id, and nothing of the token, the input or the message", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pontix-rest-handler-"));
    dirs.push(dir);
    const tokens = new ApiTokenStore(join(dir, "api-tokens.json"));
    const { secret, token } = tokens.create({ name: "t", scope: { modules: "*", writes: false } });
    const lines: { message: string; meta: Record<string, unknown> | undefined }[] = [];
    const logger: Logger = {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: (message, meta) => void lines.push({ message, meta }),
    };
    const handle = createRestHandler({ tokens, catalogue: () => [entry], allowedHosts: () => ["127.0.0.1"], version: "0", logger });
    const server = createServer((req, res) => void handle(req, res, new URL(req.url ?? "/", "http://x")));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;

    const reply = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = httpRequest(
        { host: "127.0.0.1", port, path: "/api/v1/tools/x_boom", method: "POST", agent: false, headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", host: "127.0.0.1" } },
        (res) => {
          const parts: Buffer[] = [];
          res.on("data", (part: Buffer) => parts.push(part));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(parts).toString("utf8") }));
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify({ password: "secret-input-value" }));
    });

    expect(reply.status).toBe(500);
    expect(reply.text).not.toContain("secret-input-value");
    expect(lines).toHaveLength(1);
    expect(lines[0]?.meta).toMatchObject({ tool: "x_boom", tokenId: token.id, error: "TypeError" });
    const logged = JSON.stringify(lines);
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain("secret-input-value");
    expect(logged).not.toContain("password");
  });
});
