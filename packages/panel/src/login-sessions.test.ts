import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretStore } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPanel } from "./server.js";
import { LOCALES } from "./web/i18n.js";
import { LOGIN_LOCALES, type LoginSessionLimits } from "./login-sessions.js";

/**
 * The interactive-login routes, against a fake CLI that speaks the `--io=json`
 * protocol. The CLI is a script rather than a mock so the real spawn, the real
 * stdout framing and the real stdin writes are what is tested.
 */

const PASSPHRASE = "a-long-enough-passphrase";
const SECRET = "hunter2-sentinel-value";
const PAYLOAD = "tg://login?token=SENTINEL_QR_TOKEN";

let dir: string;

/** Scenario by module id, so no test depends on environment variables. */
function fakeCli(): string {
  const path = join(dir, "fake-pontix.mjs");
  const login = (id: string) => ({ id, displayName: id, homepage: "https://x.test", sourceKind: "private_api", category: "chat", credentials: [], tools: [] });
  const inspect = {
    modules: [
      { ...login("tg"), interactiveLogin: true },
      { ...login("hang"), interactiveLogin: true },
      { ...login("crash"), interactiveLogin: true },
      { ...login("badask"), interactiveLogin: true },
      { ...login("bigqr"), interactiveLogin: true },
      { ...login("wide"), interactiveLogin: true },
      { ...login("stubborn"), interactiveLogin: true },
      { ...login("twoqr"), interactiveLogin: true },
      { ...login("plain") },
    ],
  };
  writeFileSync(
    path,
    `#!${process.execPath}
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [, , command, id] = process.argv;
if (command === "inspect") { process.stdout.write(${JSON.stringify(JSON.stringify(inspect))}); process.exit(0); }
const emit = (event) => process.stdout.write(JSON.stringify(event) + "\\n");
appendFileSync(${JSON.stringify(join(dir, "argv.log"))}, JSON.stringify(process.argv.slice(2)) + "\\n");
appendFileSync(${JSON.stringify(join(dir, "pids.log"))}, id + " " + process.pid + "\\n");
const lines = createInterface({ input: process.stdin });
const answers = [];
const waiters = [];
lines.on("line", (line) => {
  appendFileSync(${JSON.stringify(join(dir, "answers.log"))}, line + "\\n");
  const next = waiters.shift();
  if (next) next(JSON.parse(line).value);
});
// The stubborn child survives its stdin closing and a SIGTERM: only a SIGKILL ends it.
lines.on("close", () => { if (${JSON.stringify("stubborn")} !== id) process.exit(130); });
process.on("SIGTERM", () => { if (${JSON.stringify("stubborn")} !== id) process.exit(130); });
const answer = () => new Promise((resolve) => waiters.push(resolve));
if (id === "crash") { emit({ type: "say", text: "about to die" }); process.exit(1); }
if (id === "badask") { emit({ type: "ask", id: "", prompt: "?", secret: false }); await answer(); }
if (id === "twoqr") { emit({ type: "qr", payload: "tg://login?token=OLD" }); emit({ type: "qr", payload: "tg://login?token=NEW" }); await answer(); }
if (id === "stubborn") { setInterval(() => {}, 1000); await answer(); }
if (id === "wide") { process.stdout.write("\u20ac".repeat(60)); await answer(); }
if (id === "bigqr") { emit({ type: "qr", payload: "x".repeat(5000) }); await answer(); }
if (id === "hang") { emit({ type: "say", text: "waiting" }); emit({ type: "ask", id: "1", prompt: "Code?", secret: false }); await answer(); }
if (id === "tg") {
  emit({ type: "say", text: "Line one\\nsee https://my.telegram.org" });
  emit({ type: "confirm", id: "1", prompt: "Continue?" });
  if ((await answer()) !== true) { emit({ type: "done", ok: false, message: "Declined." }); process.exit(1); }
  emit({ type: "ask", id: "2", prompt: "Password?", secret: true });
  await answer();
  emit({ type: "qr", payload: ${JSON.stringify(PAYLOAD)} });
  emit({ type: "confirm", id: "3", prompt: "Scanned?" });
  await answer();
  emit({ type: "done", ok: true, message: "Connected." });
  process.exit(0);
}
`,
    { mode: 0o755 },
  );
  chmodSync(path, 0o755);
  return path;
}

async function until<T>(read: () => Promise<T | undefined>): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("timed out waiting");
}

interface Harness {
  base: string;
  headers: Record<string, string>;
  close: () => Promise<void>;
}

async function boot(limits: Partial<LoginSessionLimits> = {}, openAccess = false, withStore = true): Promise<Harness> {
  const { server, listen } = createPanel({
    ...(openAccess ? { openAccess: true } : { passphrase: PASSPHRASE }),
    configPath: join(dir, "panel.json"),
    ...(withStore ? { secrets: SecretStore.open(join(dir, "secrets.json"), "0123456789abcdef0123456789abcdef") } : {}),
    sources: { cli: fakeCli(), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
    loginSessions: limits,
    updates: null,
    port: 0,
  });
  const address = await listen();
  const base = `http://127.0.0.1:${address.port}`;
  let headers: Record<string, string> = { "content-type": "application/json" };
  if (!openAccess) {
    const response = await fetch(`${base}/api/login`, { method: "POST", headers, body: JSON.stringify({ passphrase: PASSPHRASE }) });
    const { token } = (await response.json()) as { token: string };
    headers = { ...headers, cookie: (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "", "x-pontix-token": token };
  }
  return { base, headers, close: () => new Promise((done) => server.close(() => done())) };
}

interface Events {
  events: { seq: number; type: string; [key: string]: unknown }[];
  done: boolean;
}

describe("interactive login sessions", () => {
  let panel: Harness;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pontix-login-sessions-"));
  });

  afterEach(async () => {
    await panel?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const start = (id: string, body: unknown = {}, headers = panel.headers) =>
    fetch(`${panel.base}/api/modules/${id}/interactive-login`, { method: "POST", headers, body: JSON.stringify(body) });
  const poll = async (sid: string, after = 0): Promise<Events> =>
    (await (await fetch(`${panel.base}/api/login-sessions/${sid}/events?after=${after}`, { headers: panel.headers })).json()) as Events;
  const post = (sid: string, action: string, body: unknown = {}) =>
    fetch(`${panel.base}/api/login-sessions/${sid}/${action}`, { method: "POST", headers: panel.headers, body: JSON.stringify(body) });
  const begin = async (id: string): Promise<string> => ((await (await start(id)).json()) as { session: string }).session;
  const waitFor = (sid: string, type: string, after = 0) =>
    until(async () => (await poll(sid, after)).events.find((event) => event.type === type));

  describe("starting", () => {
    it("refuses a module that does not declare an interactive login", async () => {
      panel = await boot();
      expect((await start("plain")).status).toBe(404);
      expect((await start("nope")).status).toBe(404);
    });

    it("refuses without a session and without the csrf header", async () => {
      panel = await boot();
      const { cookie } = panel.headers as { cookie: string };
      expect((await start("tg", {}, { "content-type": "application/json" })).status).toBe(401);
      expect((await start("tg", {}, { "content-type": "application/json", cookie })).status).toBe(403);
      expect((await fetch(`${panel.base}/api/login-sessions/${"a".repeat(32)}/events`)).status).toBe(401);
    });

    it("needs a credential store, since the login stores what it gets", async () => {
      panel = await boot({}, false, false);
      expect((await start("tg")).status).toBe(501);
    });

    it("refuses a bad account name", async () => {
      panel = await boot();
      expect((await start("tg", { account: "no good!" })).status).toBe(400);
    });

    it("refuses a second session for the same module and account, and allows another account", async () => {
      panel = await boot();
      const first = await begin("hang");
      expect((await start("hang")).status).toBe(409);
      expect((await start("hang", { account: "work" })).status).toBe(200);
      await post(first, "cancel");
      // Over: the same module can sign in again.
      expect((await start("hang")).status).toBe(200);
    });

    it("spawns the CLI with --io=json and the account", async () => {
      panel = await boot();
      const sid = await begin("tg");
      await waitFor(sid, "confirm");
      await start("hang", { account: "work" });
      await until(async () => (existsSync(join(dir, "argv.log")) && readFileSync(join(dir, "argv.log"), "utf8").includes("work") ? true : undefined));
      const lines = readFileSync(join(dir, "argv.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]);
      expect(lines).toContainEqual(["login", "tg", "--io=json"]);
      expect(lines.some((args) => args[1] === "hang" && args.includes("--account") && args.includes("work"))).toBe(true);
    });
  });

  describe("the language", () => {
    const argvOf = async (id: string): Promise<string[]> => {
      const lines = await until(async () => {
        if (!existsSync(join(dir, "argv.log"))) return undefined;
        const found = readFileSync(join(dir, "argv.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]).filter((args) => args[1] === id);
        return found.length > 0 ? found : undefined;
      });
      return lines[0] as string[];
    };

    it("passes the page's language to the CLI as --lang", async () => {
      panel = await boot();
      expect((await start("hang", { locale: "es" })).status).toBe(200);
      expect(await argvOf("hang")).toEqual(["login", "hang", "--io=json", "--lang", "es"]);
    });

    it("passes no flag when the page names none", async () => {
      panel = await boot();
      await start("hang");
      expect(await argvOf("hang")).toEqual(["login", "hang", "--io=json"]);
    });

    it("refuses a language the page cannot be in, and anything that is not a string", async () => {
      panel = await boot();
      for (const bad of ["fr", "es --evil", "", 5, null, ["es"]]) {
        const response = await start("hang", { locale: bad });
        expect([response.status, ((await response.json()) as { error: string }).error]).toEqual([400, "bad_locale"]);
      }
      expect(existsSync(join(dir, "argv.log"))).toBe(false);
    });

    it("accepts exactly the languages the page speaks", () => {
      expect([...LOGIN_LOCALES]).toEqual([...LOCALES]);
    });
  });

  describe("a full login", () => {
    it("streams events by cursor, routes answers, serves the QR and never echoes an answer", async () => {
      panel = await boot();
      const sid = await begin("tg");
      expect(sid).toMatch(/^[0-9a-f]{32}$/);

      const say = await waitFor(sid, "say");
      expect(say).toMatchObject({ seq: 1, text: "Line one\nsee https://my.telegram.org" });
      const confirm = await waitFor(sid, "confirm");
      expect(confirm).toMatchObject({ seq: 2, id: "1" });
      // The cursor skips what the page already has.
      expect((await poll(sid, 2)).events).toEqual([]);

      // Wrong id and wrong type are refused and reach the child as nothing.
      expect((await post(sid, "answer", { id: "9", value: true })).status).toBe(409);
      expect((await post(sid, "answer", { id: "1", value: "yes" })).status).toBe(409);
      expect((await post(sid, "answer", { id: "1", value: true })).status).toBe(200);
      // A replay of the same answer is refused.
      expect((await post(sid, "answer", { id: "1", value: true })).status).toBe(409);

      const ask = await waitFor(sid, "ask", 2);
      expect(ask).toMatchObject({ id: "2", secret: true });
      expect((await post(sid, "answer", { id: "2", value: true })).status).toBe(409);
      expect((await post(sid, "answer", { id: "2", value: SECRET })).status).toBe(200);

      const qr = await waitFor(sid, "qr");
      // The qr event points at an image and never carries the payload.
      expect(qr["src"]).toBe(`/api/login-sessions/${sid}/qr?seq=${qr.seq}`);
      await waitFor(sid, "confirm", qr.seq);
      expect((await post(sid, "answer", { id: "3", value: true })).status).toBe(200);
      const done = await waitFor(sid, "done");
      expect(done).toMatchObject({ ok: true, message: "Connected." });

      const final = JSON.stringify(await poll(sid));
      expect(final).not.toContain(SECRET);
      expect(final).not.toContain("SENTINEL_QR_TOKEN");
      expect(readFileSync(join(dir, "answers.log"), "utf8")).toContain(SECRET);
      // A finished login has spent its token.
      expect((await fetch(`${panel.base}${qr["src"] as string}`, { headers: panel.headers })).status).toBe(404);
    });

    it("serves the QR as an svg behind the gate, uncached", async () => {
      panel = await boot();
      const sid = await begin("tg");
      await waitFor(sid, "confirm");
      await post(sid, "answer", { id: "1", value: true });
      await waitFor(sid, "ask", 2);
      await post(sid, "answer", { id: "2", value: SECRET });
      const qr = await waitFor(sid, "qr");
      const src = `${panel.base}${qr["src"] as string}`;
      expect((await fetch(src)).status).toBe(401);
      const image = await fetch(src, { headers: panel.headers });
      expect(image.status).toBe(200);
      expect(image.headers.get("content-type")).toBe("image/svg+xml");
      expect(image.headers.get("cache-control")).toBe("no-store");
      const svg = await image.text();
      expect(svg).toContain("<svg");
      expect(svg).not.toContain("SENTINEL_QR_TOKEN");
      // Only a qr event's number names a payload.
      expect((await fetch(`${panel.base}/api/login-sessions/${sid}/qr?seq=1`, { headers: panel.headers })).status).toBe(404);
    });
  });

  describe("who may drive a session", () => {
    /** A second sign-in: another cookie and token for the same panel. */
    async function other(): Promise<Record<string, string>> {
      const response = await fetch(`${panel.base}/api/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ passphrase: PASSPHRASE }),
      });
      const { token } = (await response.json()) as { token: string };
      return { "content-type": "application/json", cookie: (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "", "x-pontix-token": token };
    }

    it("is invisible to another panel session, which cannot read, answer, cancel or fetch its QR", async () => {
      panel = await boot();
      const sid = await begin("tg");
      await waitFor(sid, "confirm");
      const stranger = await other();
      const base = `${panel.base}/api/login-sessions/${sid}`;
      expect((await fetch(`${base}/events`, { headers: stranger })).status).toBe(404);
      expect((await fetch(`${base}/qr?seq=1`, { headers: stranger })).status).toBe(404);
      expect((await fetch(`${base}/answer`, { method: "POST", headers: stranger, body: JSON.stringify({ id: "1", value: true }) })).status).toBe(404);
      expect((await fetch(`${base}/cancel`, { method: "POST", headers: stranger, body: "{}" })).status).toBe(404);
      // Still running, still the owner's.
      expect((await poll(sid)).done).toBe(false);
    });

    it("tells the owner which session already runs, and a stranger only that one does", async () => {
      panel = await boot();
      const sid = await begin("hang");
      const again = await start("hang");
      expect(again.status).toBe(409);
      expect(await again.json()).toEqual({ error: "login_in_progress", session: sid });
      const stranger = await start("hang", {}, await other());
      expect(stranger.status).toBe(409);
      expect(await stranger.json()).toEqual({ error: "login_in_progress" });
    });

    it("still works with no front door, where there is no cookie", async () => {
      panel = await boot({}, true);
      const sid = await begin("hang");
      await waitFor(sid, "ask");
      expect((await post(sid, "answer", { id: "1", value: "1" })).status).toBe(200);
    });

    it("says which question is waiting, so a page replaying the events can tell the older ones are answered", async () => {
      panel = await boot();
      const sid = await begin("tg");
      await waitFor(sid, "confirm");
      expect(await poll(sid)).toMatchObject({ pending: "1" });
      await post(sid, "answer", { id: "1", value: true });
      await waitFor(sid, "ask", 2);
      expect(await poll(sid)).toMatchObject({ pending: "2" });
    });
  });

  describe("a child that breaks the protocol", () => {
    it("ends the login, rather than hanging, when a question cannot be relayed", async () => {
      panel = await boot();
      const sid = await begin("badask");
      expect(await waitFor(sid, "done")).toMatchObject({ ok: false, message: "The login sent something the panel could not relay." });
    });

    it("ends the login when a QR payload is oversized", async () => {
      panel = await boot();
      const sid = await begin("bigqr");
      expect(await waitFor(sid, "done")).toMatchObject({ ok: false, message: "The login sent something the panel could not relay." });
    });

    it("measures a line in bytes, not characters", async () => {
      // An unfinished line of 60 three-byte characters is 180 bytes: over a
      // 100-byte limit, though only 60 as characters.
      panel = await boot({ maxLineBytes: 100 });
      const sid = await begin("wide");
      expect(await waitFor(sid, "done")).toMatchObject({ ok: false, message: "The login sent more than the panel accepts." });
    });
  });

  describe("the panel being stopped", () => {
    /**
     * A real process holding a login whose child ignores everything but SIGKILL,
     * so only the panel's own reaping can end it. `extra` is code for the
     * runner, to add the other signal listeners a panel might have.
     */
    async function stopRunner(extra: string): Promise<{ signal: string | null; code: number | null; output: string; childGone: () => boolean }> {
      const cli = fakeCli();
      const runner = join(dir, "runner.mjs");
      const dist = new URL("../dist/login-sessions.js", import.meta.url).href;
      writeFileSync(
        runner,
        `import { LoginSessions } from ${JSON.stringify(dist)};
const sessions = new LoginSessions();
sessions.start(${JSON.stringify(cli)}, ["login", "stubborn", "--io=json"], "stubborn@", "");
${extra}
console.log("ready");
setInterval(() => {}, 1000);
`,
      );
      const runnerProcess = spawn(process.execPath, [runner], { stdio: ["ignore", "pipe", "inherit"] });
      let output = "";
      runnerProcess.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
      await until(async () => (output.includes("ready") ? true : undefined));
      const pid = await until(async () => {
        if (!existsSync(join(dir, "pids.log"))) return undefined;
        const found = Number(readFileSync(join(dir, "pids.log"), "utf8").split("\n").find((line) => line.startsWith("stubborn "))?.split(" ")[1]);
        return found > 0 ? found : undefined;
      });
      const alive = (): boolean => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      try {
        const exited = new Promise<{ signal: string | null; code: number | null }>((done) =>
          runnerProcess.once("exit", (code, signal) => done({ code, signal })),
        );
        runnerProcess.kill("SIGTERM");
        const ended = await exited;
        await until(async () => (alive() ? undefined : true));
        return { ...ended, output, childGone: () => !alive() };
      } finally {
        // A red test must not leave the child behind.
        if (alive()) process.kill(pid, "SIGKILL");
        runnerProcess.kill("SIGKILL");
      }
    }

    it("reaps its login children on SIGTERM and still dies of the signal", async () => {
      const ended = await stopRunner("");
      expect(ended.signal).toBe("SIGTERM");
      expect(ended.childGone()).toBe(true);
    });

    it("reaps, and leaves the shutdown to another listener rather than raising the signal again", async () => {
      // The other listener ends the process itself after a moment, and by SIGKILL
      // so that the exit hook cannot do the reaping: only the signal handler can.
      const ended = await stopRunner(
        `let calls = 0;
process.on("SIGTERM", () => { calls += 1; console.log("other:" + calls); setTimeout(() => process.kill(process.pid, "SIGKILL"), 300); });`,
      );
      expect(ended.signal).toBe("SIGKILL");
      expect(ended.output.match(/other:/g)).toHaveLength(1);
      expect(ended.childGone()).toBe(true);
    });
  });

  describe("a refreshed QR", () => {
    it("keeps only the latest: the superseded image is gone", async () => {
      panel = await boot();
      const sid = await begin("twoqr");
      await until(async () => ((await poll(sid)).events.filter((event) => event.type === "qr").length === 2 ? true : undefined));
      const [first, second] = (await poll(sid)).events.filter((event) => event.type === "qr");
      expect((await fetch(`${panel.base}${first?.["src"] as string}`, { headers: panel.headers })).status).toBe(404);
      const latest = await fetch(`${panel.base}${second?.["src"] as string}`, { headers: panel.headers });
      expect(latest.status).toBe(200);
      expect(await latest.text()).toContain("<svg");
    });
  });

  describe("ending", () => {
    it("cancels: the child is killed and the session reports it", async () => {
      panel = await boot();
      const sid = await begin("hang");
      await waitFor(sid, "ask");
      expect((await post(sid, "cancel")).status).toBe(200);
      const done = await waitFor(sid, "done");
      expect(done).toMatchObject({ ok: false, message: "The login was cancelled." });
      expect((await poll(sid)).done).toBe(true);
      // Answers after the end go nowhere.
      expect((await post(sid, "answer", { id: "1", value: "123" })).status).toBe(409);
    });

    it("times out", async () => {
      panel = await boot({ timeoutMs: 400 });
      const sid = await begin("hang");
      const done = await waitFor(sid, "done");
      expect(done).toMatchObject({ ok: false, message: "The login timed out." });
    });

    it("says so when the child dies without a done", async () => {
      panel = await boot();
      const sid = await begin("crash");
      const done = await waitFor(sid, "done");
      expect(done).toMatchObject({ ok: false, message: "The login ended unexpectedly." });
    });

    it("drops a finished session after the retention, and 404s unknown ids", async () => {
      panel = await boot({ retainMs: 200 });
      const sid = await begin("crash");
      await waitFor(sid, "done");
      await until(async () => ((await fetch(`${panel.base}/api/login-sessions/${sid}/events`, { headers: panel.headers })).status === 404 ? true : undefined));
      expect((await post(sid, "cancel")).status).toBe(404);
      expect((await fetch(`${panel.base}/api/login-sessions/${"0".repeat(32)}/events`, { headers: panel.headers })).status).toBe(404);
    });

    it("refuses more sessions than the limit", async () => {
      panel = await boot({ maxSessions: 1 });
      await begin("hang");
      expect((await start("hang", { account: "other" })).status).toBe(429);
    });

    it("kills its children when the panel closes", async () => {
      panel = await boot();
      const sid = await begin("hang");
      await waitFor(sid, "ask");
      const pid = Number(readFileSync(join(dir, "pids.log"), "utf8").split("\n").find((line) => line.startsWith("hang "))?.split(" ")[1]);
      expect(pid).toBeGreaterThan(0);
      await panel.close();
      panel = { ...panel, close: async () => {} };
      await until(async () => {
        try {
          process.kill(pid, 0);
          return undefined;
        } catch {
          return true;
        }
      });
    });
  });
});
