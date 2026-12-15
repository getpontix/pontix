import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretStore } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPanel } from "./server.js";

/**
 * A connector for a self-hosted service, through the panel's own routes: the
 * address is checked the way the CLI checks it, a changed address takes the
 * token saved for the old one with it, and signing in needs an address first.
 */

const KEY = "0123456789abcdef0123456789abcdef";
let dir: string;
let store: SecretStore;
let close: () => Promise<void>;
let base: string;
let headers: Record<string, string>;
const PASSPHRASE = "a-long-enough-passphrase";

const FIELDS = [
  { name: "serverUrl", env: "PONTIX_CI_SERVER_URL", required: true, secret: false, description: "Server", kind: "serverUrl" },
  { name: "token", env: "PONTIX_CI_TOKEN", required: true, secret: true, description: "Token", setBy: "login" },
  { name: "backupToken", env: "PONTIX_CI_BACKUP", required: false, secret: true, description: "Backup" },
  { name: "label", env: "PONTIX_CI_LABEL", required: false, secret: false, description: "Label" },
];

function fakeCli(): string {
  const path = join(dir, "fake-pontix.mjs");
  const module = (id: string, credentials: unknown[]) => ({
    id,
    displayName: id,
    homepage: "https://x.test",
    sourceKind: "private_api",
    category: "other",
    credentials,
    interactiveLogin: true,
    browserLogin: true,
    tools: [],
  });
  const inspect = { modules: [module("ci", FIELDS), module("plain", [{ name: "token", env: "PONTIX_PLAIN_TOKEN", required: true, secret: true, description: "t", setBy: "login" }])] };
  writeFileSync(
    path,
    `#!${process.execPath}
import { appendFileSync } from "node:fs";
const [, , command] = process.argv;
if (command === "inspect") { process.stdout.write(${JSON.stringify(JSON.stringify(inspect))}); process.exit(0); }
appendFileSync(${JSON.stringify(join(dir, "started.log"))}, process.argv.slice(2).join(" ") + "\\n");
process.stdout.write(JSON.stringify({ type: "done", ok: true, message: "ok" }) + "\\n");
`,
    { mode: 0o755 },
  );
  chmodSync(path, 0o755);
  return path;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pontix-panel-url-"));
  store = SecretStore.open(join(dir, "secrets.json"), KEY);
  const { server, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: join(dir, "panel.json"),
    secrets: store,
    sources: { cli: fakeCli(), envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") },
    updates: null,
    port: 0,
  });
  base = `http://127.0.0.1:${(await listen()).port}`;
  close = () => new Promise((done) => server.close(() => done()));
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASSPHRASE }),
  });
  const token = ((await login.json()) as { token: string }).token;
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  headers = { "content-type": "application/json", cookie, "x-pontix-token": token };
});

afterEach(async () => {
  await close();
  rmSync(dir, { recursive: true, force: true });
});

const post = (path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
const save = (values: Record<string, string>, account?: string) =>
  post("/api/modules/ci/credentials", { values, ...(account === undefined ? {} : { account }) });

describe("saving a server address in the panel", () => {
  it("stores it normalised, and says what was saved without echoing a value", async () => {
    const response = await save({ serverUrl: "https://CI.example.com/woodpecker" });
    expect(response.status).toBe(200);
    expect(store.get("ci", "serverUrl")).toBe("https://ci.example.com/woodpecker/");
    expect(JSON.stringify(await response.json())).not.toContain("ci.example.com");
  });

  it.each([
    ["http://ci.example.com", "not_https"],
    ["https://user:pw@ci.example.com", "userinfo"],
    ["https://ci.example.com/?x=1", "query"],
    ["https://ci.example.com/#x", "fragment"],
    ["https://ci.example.com/a/../b", "bad_path"],
    ["https://ci.example.com/a%2fb", "bad_path"],
    ["ci.example.com/x", "not_url"],
  ])("refuses %s with the same rule as the CLI, and saves none of the request", async (bad, reason) => {
    const response = await save({ serverUrl: bad, label: "mine" });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string; reason: string; message: string };
    expect(body).toMatchObject({ error: "invalid_server_url", reason });
    expect(body.message).not.toContain(bad);
    expect(store.fieldsFor("ci")).toEqual([]);
  });

  it("drops the token saved for the old address when the address changes", async () => {
    store.set("ci", "serverUrl", "https://old.example.com/");
    store.set("ci", "token", "old-token");
    store.set("ci", "backupToken", "old-backup");
    store.set("ci", "label", "mine");

    expect((await save({ serverUrl: "https://new.example.com" })).status).toBe(200);

    expect(store.get("ci", "serverUrl")).toBe("https://new.example.com/");
    expect(store.get("ci", "token")).toBeUndefined();
    expect(store.get("ci", "backupToken")).toBeUndefined();
    // Not a secret and not made by the login: it is the person's own setting.
    expect(store.get("ci", "label")).toBe("mine");
  });

  it("names what it took away, and nothing else, so the page can say so", async () => {
    store.set("ci", "serverUrl", "https://old.example.com/");
    store.set("ci", "token", "old-token");
    store.set("ci", "backupToken", "old-backup");
    const changed = (await (await save({ serverUrl: "https://new.example.com", backupToken: "new" })).json()) as { discarded?: string[] };
    expect(changed.discarded).toEqual(["token"]);
    expect(JSON.stringify(changed)).not.toContain("old-token");

    const same = (await (await save({ serverUrl: "https://new.example.com" })).json()) as { discarded?: string[] };
    expect(same).not.toHaveProperty("discarded");
  });

  it("keeps a secret that arrives with the new address", async () => {
    store.set("ci", "serverUrl", "https://old.example.com/");
    store.set("ci", "token", "old-token");
    await save({ serverUrl: "https://new.example.com", backupToken: "for-new" });
    expect(store.get("ci", "backupToken")).toBe("for-new");
    expect(store.get("ci", "token")).toBeUndefined();
  });

  it("keeps everything when the same address is saved again, however it is typed", async () => {
    store.set("ci", "serverUrl", "https://ci.example.com/");
    store.set("ci", "token", "kept");
    await save({ serverUrl: "https://CI.example.com" });
    expect(store.get("ci", "token")).toBe("kept");
  });

  it("drops them too when the address is cleared", async () => {
    store.set("ci", "serverUrl", "https://ci.example.com/");
    store.set("ci", "token", "old-token");
    await save({ serverUrl: "" });
    expect(store.get("ci", "serverUrl")).toBeUndefined();
    expect(store.get("ci", "token")).toBeUndefined();
  });

  it("leaves tokens alone when a save does not touch the address", async () => {
    store.set("ci", "serverUrl", "https://ci.example.com/");
    store.set("ci", "token", "kept");
    await save({ label: "x" });
    expect(store.get("ci", "token")).toBe("kept");
  });

  it("keeps each account's slot to itself", async () => {
    store.set("ci", "serverUrl", "https://main.example.com/");
    store.set("ci", "token", "main-token");
    store.set("ci", "serverUrl", "https://work.example.com/", "work");
    store.set("ci", "token", "work-token", "work");

    await save({ serverUrl: "https://other.example.com" }, "work");

    expect(store.get("ci", "serverUrl", "work")).toBe("https://other.example.com/");
    expect(store.get("ci", "token", "work")).toBeUndefined();
    expect(store.get("ci", "serverUrl")).toBe("https://main.example.com/");
    expect(store.get("ci", "token")).toBe("main-token");
  });

  it("behaves as before for a connector with no server address", async () => {
    expect((await post("/api/modules/plain/credentials", { values: { token: "t" } })).status).toBe(200);
    expect(store.get("plain", "token")).toBe("t");
    await post("/api/modules/plain/credentials", { values: { token: "" } });
    expect(store.get("plain", "token")).toBeUndefined();
  });
});

describe("what the panel tells the page about a server address", () => {
  it("marks the field, and only with the one known marker", async () => {
    const { modules } = (await (await fetch(`${base}/api/modules`, { headers })).json()) as {
      modules: { id: string; credentials: { name: string; kind?: string }[] }[];
    };
    const ci = modules.find((module) => module.id === "ci");
    expect(ci?.credentials.find((field) => field.name === "serverUrl")?.kind).toBe("serverUrl");
    expect(ci?.credentials.find((field) => field.name === "token")).not.toHaveProperty("kind");
  });
});

describe("signing in against a self-hosted server from the panel", () => {
  const start = (body: unknown = {}) => post("/api/modules/ci/interactive-login", body);
  const started = () => (existsSync(join(dir, "started.log")) ? readFileSync(join(dir, "started.log"), "utf8") : "");

  it("says the address is missing instead of starting a login that cannot go anywhere", async () => {
    const response = await start();
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "server_url_missing", field: "serverUrl" });
    expect(started()).toBe("");
  });

  it("starts once the address is saved", async () => {
    await save({ serverUrl: "https://ci.example.com" });
    const response = await start();
    expect(response.status).toBe(200);
    for (let attempt = 0; attempt < 50 && started() === ""; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(started()).toContain("login ci --io=json");
  });

  it("asks for the address of the account it is for, not of another", async () => {
    await save({ serverUrl: "https://ci.example.com" });
    const response = await start({ account: "work" });
    expect(response.status).toBe(400);
    expect(started()).toBe("");
  });

  it("does not ask anything of a connector without a server address", async () => {
    expect((await post("/api/modules/plain/interactive-login", {})).status).toBe(200);
  });
});
