import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * Accounts through the real binary: two accounts of one connector served at
 * once, and the commands that pick one. Needs `pnpm -r build`, like the other
 * end-to-end tests.
 */
const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "../dist/index.js");
const run = promisify(execFile);

let upstream: Server;
let baseUrl: string;
let dir: string;
let client: Client | undefined;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pontix-cli-accounts-"));
  // The refresh hands out a token that names whoever's refresh token it was, and the customer
  // endpoint answers with it, so each account's answer proves whose it was.
  upstream = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const send = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.method === "POST" && url.pathname === "/api/auth/tokens/") {
      let raw = "";
      request.on("data", (chunk: Buffer) => (raw += chunk.toString()));
      request.on("end", () => {
        const who = (JSON.parse(raw) as { refresh_token: string }).refresh_token;
        send(200, { access_token: `tok-${who}`, customer_id: "7" });
      });
      return;
    }
    const token = String(request.headers.authorization ?? "").replace("Bearer tok-", "");
    if (token === "" || url.pathname !== "/api/customers/7/") {
      send(404, {});
      return;
    }
    send(200, { id: "7", email: token, first_name: "A", last_name: "B", postal_code: "28001" });
  });
  await new Promise<void>((ready) =>
    upstream.listen(0, "127.0.0.1", () => {
      baseUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/api`;
      ready();
    }),
  );
});

afterEach(async () => {
  await client?.close();
  client = undefined;
  await new Promise((closed) => upstream.close(closed));
  rmSync(dir, { recursive: true, force: true });
});

const baseEnv = () => ({
  PATH: process.env["PATH"] ?? "",
  // Never the real home: a store there wins over these variables, so a machine
  // with a connected account would answer with its owner's credentials.
  HOME: dir,
  PONTIX_MERCADONA_BASE_URL: baseUrl,
  PONTIX_RATE_LIMIT_RPM: "600",
  PONTIX_MERCADONA_REFRESH_TOKEN: "personal@example.test",
  PONTIX_MERCADONA_REFRESH_TOKEN__WORK: "work@example.test",
  // Every declared field is per account, the base URL included: without its
  // own, the second account would talk to the real service.
  PONTIX_MERCADONA_BASE_URL__WORK: baseUrl,
});

async function pontix(args: string[], env: Record<string, string> = baseEnv()) {
  try {
    const { stdout, stderr } = await run(process.execPath, [CLI, ...args], { env });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
}

describe("serving two accounts of one connector", () => {
  it("answers each with its own data, and the primary is the one named in accounts.json", async () => {
    const accountsFile = join(dir, "accounts.json");
    writeFileSync(accountsFile, JSON.stringify({ mercadona: { primary: "personal" } }));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI, "serve", "mercadona", "--accounts-file", accountsFile],
      env: baseEnv(),
      stderr: "ignore",
    });
    client = new Client({ name: "e2e", version: "0.0.0" });
    await client.connect(transport);

    const ask = async (args: Record<string, unknown>) => {
      const result = await client!.callTool({ name: "mercadona_get_customer", arguments: args });
      return JSON.parse((result.content as Array<{ text: string }>)[0]?.text ?? "{}") as { email?: string };
    };
    expect((await ask({})).email).toBe("personal@example.test");
    expect((await ask({ account: "personal" })).email).toBe("personal@example.test");
    expect((await ask({ account: "work" })).email).toBe("work@example.test");
  });
});

describe("pontix check --account", () => {
  it("checks the named account and says which one, leaving the primary report as it was", async () => {
    const primary = await pontix(["check", "mercadona"]);
    expect(JSON.parse(primary.stdout)).toEqual({ module: "mercadona", ok: true });

    const work = await pontix(["check", "mercadona", "--account", "work"], {
      ...baseEnv(),
      PONTIX_MERCADONA_REFRESH_TOKEN__WORK: "",
    });
    expect(work.code).toBe(1);
    expect(JSON.parse(work.stdout)).toMatchObject({ module: "mercadona", account: "work", ok: false, stage: "credentials" });

    const ok = await pontix(["check", "mercadona", "--account", "work"]);
    expect(JSON.parse(ok.stdout)).toEqual({ module: "mercadona", account: "work", ok: true });
  });

  it("treats the primary account's own name as the primary", async () => {
    const accountsFile = join(dir, "accounts.json");
    writeFileSync(accountsFile, JSON.stringify({ mercadona: { primary: "personal" } }));
    const report = await pontix(["check", "mercadona", "--account", "personal", "--accounts-file", accountsFile]);
    expect(JSON.parse(report.stdout)).toEqual({ module: "mercadona", ok: true });
  });

  it("refuses a name that cannot be an account", async () => {
    const report = await pontix(["check", "mercadona", "--account", "My-Work"]);
    expect(report.code).toBe(1);
    expect(report.stderr).toMatch(/--account "My-Work" is not an account name/);
  });
});

describe("pontix accounts", () => {
  it("lists the accounts, names the primary one, and refuses a name another account holds", async () => {
    const accountsFile = join(dir, "accounts.json");
    const listed = await pontix(["accounts", "list", "mercadona", "--accounts-file", accountsFile]);
    expect(JSON.parse(listed.stdout)).toEqual({
      module: "mercadona",
      accounts: [
        { name: "default", primary: true },
        { name: "work", primary: false },
      ],
    });

    const named = await pontix(["accounts", "primary", "mercadona", "personal", "--accounts-file", accountsFile]);
    expect(named.code).toBe(0);
    expect(JSON.parse(readFileSync(accountsFile, "utf8"))).toEqual({ mercadona: { primary: "personal" } });

    const clash = await pontix(["accounts", "primary", "mercadona", "work", "--accounts-file", accountsFile]);
    expect(clash.code).toBe(1);
    expect(clash.stderr).toMatch(/already another account/);
  });
});
