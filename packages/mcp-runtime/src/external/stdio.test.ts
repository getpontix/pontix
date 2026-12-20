import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UpstreamClient } from "./client.js";
import { createStdioSupervisor } from "./supervisor.js";
import { McpLaunchError, MAX_STDERR_LINE_CHARS, buildChildEnv, prepareStdioLaunch, type StdioLaunchRequest } from "./stdio.js";

const script = fileURLToPath(new URL("./fixtures/env-server.mjs", import.meta.url));

let root: string;
const open: UpstreamClient[] = [];
const restore: (() => void)[] = [];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pontix-stdio-"));
});
afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.close()));
  for (const undo of restore.splice(0)) undo();
  await rm(root, { recursive: true, force: true });
});

/** Sets a variable in Pontix's own environment for the length of the test. */
function setParentEnv(name: string, value: string): void {
  const before = process.env[name];
  process.env[name] = value;
  restore.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

function request(extra: Partial<StdioLaunchRequest> = {}, logs: { message: string; meta: unknown }[] = []): StdioLaunchRequest {
  return {
    serverId: "fixture",
    install: { dir: root, command: process.execPath, args: [script] },
    env: {},
    resolveSecret: () => undefined,
    logger: { warn: (message, meta) => void logs.push({ message, meta }) },
    ...extra,
  };
}

async function connect(req: StdioLaunchRequest) {
  const launch = await prepareStdioLaunch(req, { rootDir: root });
  const client = new UpstreamClient(launch.makeTransport, { serverId: "fixture", secrets: launch.secrets });
  open.push(client);
  await client.connect();
  return client;
}

async function childEnv(client: UpstreamClient): Promise<Record<string, string>> {
  const result = await client.callTool("env", {}, { mayWrite: false });
  const first = (result.content as { type: string; text: string }[])[0]!;
  return JSON.parse(first.text) as Record<string, string>;
}

describe("the child's environment", () => {
  it("holds only the declared env, PATH, NODE_ENV and a per-server HOME", async () => {
    setParentEnv("PONTIX_SECRET_KEY", "super-secret-key");
    setParentEnv("SENTINEL_FROM_PARENT", "leaked");
    const client = await connect(
      request({
        env: { API_URL: { value: "https://dokploy.example" }, API_KEY: { secret: "mcp.fixture.key" } },
        resolveSecret: (key) => (key === "mcp.fixture.key" ? "s3cret-value" : undefined),
      }),
    );
    const { __cwd, ...env } = await childEnv(client);

    expect(env["API_URL"]).toBe("https://dokploy.example");
    expect(env["API_KEY"]).toBe("s3cret-value");
    expect(env["PONTIX_SECRET_KEY"]).toBeUndefined();
    expect(env["SENTINEL_FROM_PARENT"]).toBeUndefined();
    expect(env["HOME"]).toBe(join(root, "fixture", "home"));
    expect(existsSync(join(root, "fixture", "home"))).toBe(true);
    expect(env["NODE_ENV"]).toBeDefined();
    // Not even the names the SDK would copy from Pontix's own environment.
    // (macOS adds __CF_USER_TEXT_ENCODING to every child itself.)
    const keys = Object.keys(env).filter((k) => k !== "__CF_USER_TEXT_ENCODING").sort();
    expect(keys).toEqual(["API_KEY", "API_URL", "HOME", "NODE_ENV", "PATH"]);
    expect(await realpath(__cwd as string)).toBe(await realpath(root));
  });

  it("builds the same allowlist without a process", async () => {
    const { env, secrets } = await buildChildEnv(
      { env: { A: { value: "1" }, B: { secret: "k" } }, resolveSecret: () => "sv" },
      "/home/x",
      { PATH: "/bin", NODE_ENV: "test", PONTIX_SECRET_KEY: "no" },
    );
    expect(env).toEqual({ PATH: "/bin", NODE_ENV: "test", A: "1", B: "sv", HOME: "/home/x" });
    expect(secrets).toEqual(["sv"]);
  });

  it("defaults NODE_ENV to production and refuses to declare HOME", async () => {
    const built = await buildChildEnv({ env: {}, resolveSecret: () => undefined }, "/h", {});
    expect(built.env).toEqual({ NODE_ENV: "production", HOME: "/h" });
    await expect(buildChildEnv({ env: { HOME: { value: "/elsewhere" } }, resolveSecret: () => undefined }, "/h", {})).rejects.toMatchObject({ kind: "reserved_env" });
  });

  it("fails on a missing or empty secret, naming the key and never the value", async () => {
    for (const value of [undefined, ""]) {
      const error = await prepareStdioLaunch(request({ env: { TOKEN: { secret: "mcp.fixture.token" } }, resolveSecret: () => value }), { rootDir: root }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(McpLaunchError);
      expect((error as McpLaunchError).kind).toBe("missing_secret");
      expect((error as McpLaunchError).message).toContain("mcp.fixture.token");
    }
  });

  it("resolves secrets afresh on every prepare, so a rotated one is picked up", async () => {
    let value = "one";
    const req = request({ env: { T: { secret: "k" } }, resolveSecret: () => value });
    expect((await prepareStdioLaunch(req, { rootDir: root })).secrets).toEqual(["one"]);
    value = "two";
    expect((await prepareStdioLaunch(req, { rootDir: root })).secrets).toEqual(["two"]);
  });
});

describe("the child's stderr and stdout", () => {
  it("forwards stderr lines to the logger, scrubbed and cut, and writes nothing to Pontix's stdout", async () => {
    const written = vi.spyOn(process.stdout, "write");
    restore.push(() => written.mockRestore());
    const logs: { message: string; meta: unknown }[] = [];
    const client = await connect(
      request({ env: { FIXTURE_TOKEN: { secret: "k" } }, resolveSecret: () => "tok-123456" }, logs),
    );
    await childEnv(client);
    await vi.waitFor(() => expect(logs.length).toBeGreaterThanOrEqual(3));

    const lines = logs.map((l) => (l.meta as { line: string; server: string }).line);
    expect(logs.every((l) => (l.meta as { server: string }).server === "fixture")).toBe(true);
    expect(lines).toContain("plain line");
    expect(lines).toContain("leaks [redacted] here");
    expect(lines.some((l) => l.includes("tok-123456"))).toBe(false);
    const long = lines.find((l) => l.startsWith("xxx"))!;
    expect(long.length).toBe(MAX_STDERR_LINE_CHARS + 3);
    expect(long.endsWith("...")).toBe(true);

    // The protocol runs on the child's stdout pipe; none of it, and none of
    // the stderr, may surface on Pontix's own stdout.
    expect(written).not.toHaveBeenCalled();
  });
});

describe("a secret split across a forced flush", () => {
  it("never reaches the log, whole or in part", async () => {
    const secret = "Zq9-KV7m-P3wL-8dYh";
    // 31 filler characters and the first ten of the secret make 41, one past the
    // lowered limit of 40, so the buffer is cut with half the secret in it.
    const split = `${"x".repeat(31)}${secret.slice(0, 10)}|${secret.slice(10)}`;
    const logs: { message: string; meta: unknown }[] = [];
    const launch = await prepareStdioLaunch(
      request({ env: { FIXTURE_TOKEN: { secret: "k" }, FIXTURE_SPLIT: { value: split } }, resolveSecret: () => secret }, logs),
      { rootDir: root, maxPendingStderrChars: 40 },
    );
    const client = new UpstreamClient(launch.makeTransport, { serverId: "fixture", secrets: launch.secrets });
    open.push(client);
    await client.connect();
    await childEnv(client);
    await vi.waitFor(() => expect(logs.map((l) => (l.meta as { line: string }).line).join("")).toContain("[redacted]"));

    const lines = logs.map((l) => (l.meta as { line: string }).line);
    // No logged line holds any run of four or more characters of the secret.
    for (const line of lines) {
      for (let i = 0; i + 4 <= secret.length; i++) expect(line).not.toContain(secret.slice(i, i + 4));
    }
    expect(lines.join("")).not.toContain(secret);
  });
});

describe("private directories", () => {
  it.skipIf(process.platform === "win32")("creates the server's home with mode 0700", async () => {
    await prepareStdioLaunch(request(), { rootDir: join(root, "fresh") });
    for (const dir of [join(root, "fresh", "fixture"), join(root, "fresh", "fixture", "home")]) {
      expect((await stat(dir)).mode & 0o777).toBe(0o700);
    }
  });
});

describe("shutdown", () => {
  it("closing the client ends the child", async () => {
    const launch = await prepareStdioLaunch(request(), { rootDir: root });
    const transport = launch.makeTransport();
    const client = new UpstreamClient(() => transport, { serverId: "fixture" });
    await client.connect();
    const pid = transport.pid!;
    expect(() => process.kill(pid, 0)).not.toThrow();
    await client.close();
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
  });
});

describe("createStdioSupervisor", () => {
  it("installs through the injected installer, launches the real child and stops it", async () => {
    const supervisor = createStdioSupervisor(
      "fixture",
      { transport: "stdio", enabled: true, tools: {}, package: "env-fixture", version: "1.0.0", env: { A: { value: "1" } } },
      {
        rootDir: root,
        logger: { info: () => undefined, warn: () => undefined },
        resolveSecret: () => undefined,
        install: async () => ({ dir: root, entry: script, command: process.execPath, args: [script], integrity: "sha512-x", reused: true }),
      },
    );
    await supervisor.start();
    expect(supervisor.status.state).toBe("ready");
    const env = await childEnv(supervisor.client!);
    expect(env["A"]).toBe("1");
    await supervisor.stop();
    expect(supervisor.client).toBeUndefined();
  });

  it("logs a notice, and still starts, when the package declares another Node", async () => {
    const warn = vi.fn();
    const supervisor = createStdioSupervisor(
      "fixture",
      { transport: "stdio", enabled: true, tools: {}, package: "env-fixture", version: "1.0.0", env: {} },
      {
        rootDir: root,
        logger: { info: () => undefined, warn },
        resolveSecret: () => undefined,
        install: async () => ({
          dir: root,
          entry: script,
          command: process.execPath,
          args: [script],
          integrity: "sha512-x",
          reused: true,
          nodeMismatch: { required: ">=24", running: "22.22.1" },
        }),
      },
    );
    await supervisor.start();
    expect(supervisor.status.state).toBe("ready");
    expect(warn).toHaveBeenCalledWith("mcp server package declares another Node", expect.objectContaining({ server: "fixture", message: expect.stringContaining(">=24") }));
    await supervisor.stop();
  });
});
