import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretStore, readAccounts } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPanel } from "./server.js";

/**
 * Several accounts of one connector, through the panel's HTTP API.
 *
 * The CLI is a script that records its arguments, so what is pinned is what the
 * panel asks it to do for an account; the secret store is real, so what is
 * pinned about storage is where the bytes actually land.
 */
const PASSPHRASE = "a-long-enough-passphrase";
const KEY = "0123456789abcdef0123456789abcdef";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const realFetch = globalThis.fetch;

const FIELDS = (prefix: string, names: readonly string[]) =>
  names.map((name) => ({
    name,
    env: `PONTIX_${prefix}_${name.toUpperCase()}`,
    required: true,
    secret: name !== "email",
    description: "",
  }));

const INSPECT = {
  modules: [
    {
      id: "mercadona",
      displayName: "Mercadona",
      homepage: "https://tienda.mercadona.es",
      sourceKind: "private_api",
      category: "supermarket",
      credentials: FIELDS("MERCADONA", ["email", "password"]),
      tools: [],
    },
    {
      id: "gcal",
      displayName: "Google Calendar",
      homepage: "https://calendar.google.com",
      sourceKind: "official_api",
      category: "calendar",
      credentials: FIELDS("GCAL", ["clientId", "clientSecret", "refreshToken"]),
      oauth: {
        authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: TOKEN_URL,
        scopes: ["calendar"],
        clientIdField: "clientId",
        clientSecretField: "clientSecret",
        refreshTokenField: "refreshToken",
      },
      tools: [],
    },
    {
      id: "duin",
      displayName: "Duin",
      homepage: "https://duin.example",
      sourceKind: "official_api",
      category: "sport",
      credentials: FIELDS("DUIN", ["refreshToken"]),
      oauth: {
        authorizationUrl: "https://auth.duin.example/authorize",
        tokenUrl: "https://auth.duin.example/token",
        scopes: ["read"],
        clientId: "public-client",
        redirectUri: "duin://callback",
        refreshTokenField: "refreshToken",
      },
      tools: [],
    },
  ],
};

let dir: string;
let close: () => Promise<void>;
let base: string;
let store: SecretStore;
let accountsFile: string;
let headers: Record<string, string>;

/** Writes the fake CLI: every call is appended to `argv.log`, `inspect` is the fixture above. */
function fakeCli(): string {
  const path = join(dir, "fake-pontix");
  writeFileSync(
    path,
    `#!/bin/sh
echo "$@" >> "${join(dir, "argv.log")}"
case "$1" in
  check) echo '{"module":"'"$2"'","ok":true}'; exit 0 ;;
  login) case "$*" in *"--account maria"*) sleep 1 ;; esac; echo "Signed in."; exit 0 ;;
esac
cat <<'JSON'
${JSON.stringify(INSPECT)}
JSON
`,
  );
  chmodSync(path, 0o755);
  return path;
}

/** The arguments of every spawn that was not `inspect`. */
function spawned(): string[] {
  try {
    return readFileSync(join(dir, "argv.log"), "utf8")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("inspect"));
  } catch {
    return [];
  }
}

async function start(extra: { secrets?: boolean } = {}): Promise<void> {
  const { server, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: join(dir, "panel.json"),
    ...(extra.secrets === false ? {} : { secrets: store }),
    sources: {
      cli: fakeCli(),
      envFile: join(dir, "pontix.env"),
      statusFile: join(dir, "status.json"),
      iconDir: join(dir, "icons"),
      accountsFile,
    },
    port: 0,
  });
  const address = await listen();
  base = `http://127.0.0.1:${address.port}`;
  close = () => new Promise((done) => server.close(() => done(undefined)));
  const login = await realFetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASSPHRASE }),
  });
  const token = ((await login.json()) as { token: string }).token;
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  headers = { "content-type": "application/json", cookie, "x-pontix-token": token };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-panel-accounts-"));
  writeFileSync(join(dir, "pontix.env"), "");
  store = SecretStore.open(join(dir, "secrets.json"), KEY);
  accountsFile = join(dir, "accounts.json");
});

afterEach(async () => {
  await close();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

const post = (path: string, body: unknown, over: Record<string, string> = headers) =>
  realFetch(`${base}${path}`, { method: "POST", headers: over, body: JSON.stringify(body) });

interface Listed {
  readonly id: string;
  readonly credentials: readonly { name: string; set: boolean; storedHere?: boolean }[];
  readonly accounts: readonly {
    name: string;
    primary: boolean;
    credentials: readonly { name: string; set: boolean; storedHere?: boolean }[];
  }[];
}
async function modules(): Promise<Listed[]> {
  const answer = (await (await realFetch(`${base}/api/modules`, { headers })).json()) as { modules: Listed[] };
  return answer.modules;
}
const find = async (id: string) => (await modules()).find((module) => module.id === id) as Listed;

describe("listing accounts", () => {
  it("lists the primary first, with each account's own credentials, and keeps the top level as the primary's", async () => {
    store.set("mercadona", "email", "p@example.test");
    store.set("mercadona", "email", "m@example.test", "maria");
    await start();

    const module = await find("mercadona");

    expect(module.accounts.map((account) => [account.name, account.primary])).toEqual([
      ["principal", true],
      ["maria", false],
    ]);
    expect(module.accounts[1]?.credentials.find((field) => field.name === "email")).toMatchObject({
      set: true,
      storedHere: true,
    });
    expect(module.accounts[1]?.credentials.find((field) => field.name === "password")?.set).toBe(false);
    // Compatibility: what the top level says is the primary account's.
    expect(module.credentials).toEqual(module.accounts[0]?.credentials);
  });

  it("is one primary account called principal for a setup that never heard of accounts", async () => {
    await start();
    const module = await find("mercadona");

    expect(module.accounts).toHaveLength(1);
    expect(module.accounts[0]).toMatchObject({ name: "principal", primary: true });
  });

  it("names the primary after accounts.json and still reads the unsuffixed store key", async () => {
    store.set("mercadona", "password", "pw");
    writeFileSync(accountsFile, JSON.stringify({ mercadona: { primary: "personal" } }));
    await start();

    const module = await find("mercadona");

    expect(module.accounts[0]).toMatchObject({ name: "personal", primary: true });
    expect(module.accounts[0]?.credentials.find((field) => field.name === "password")?.set).toBe(true);
  });
});

describe("saving for an account", () => {
  beforeEach(start);

  it("stores a second account under module@account and leaves the primary alone", async () => {
    const response = await post("/api/modules/mercadona/credentials", {
      account: "maria",
      values: { password: "maria-pw" },
    });

    expect(response.status).toBe(200);
    expect(store.get("mercadona", "password", "maria")).toBe("maria-pw");
    expect(store.get("mercadona", "password")).toBeUndefined();
    expect(store.accountsFor("mercadona")).toEqual(["maria"]);
    expect(await response.text()).not.toContain("maria-pw");
  });

  it("stores for the primary when no account is named, or when the primary's own name is", async () => {
    await post("/api/modules/mercadona/credentials", { values: { password: "one" } });
    expect(store.get("mercadona", "password")).toBe("one");

    writeFileSync(accountsFile, JSON.stringify({ mercadona: { primary: "personal" } }));
    await post("/api/modules/mercadona/credentials", { account: "personal", values: { password: "two" } });

    expect(store.get("mercadona", "password")).toBe("two");
    expect(store.accountsFor("mercadona")).toEqual([]);
  });

  it("forgets one account's field without touching the other", async () => {
    store.set("mercadona", "password", "prim");
    store.set("mercadona", "password", "mar", "maria");

    await post("/api/modules/mercadona/credentials", { account: "maria", values: { password: "" } });

    expect(store.get("mercadona", "password", "maria")).toBeUndefined();
    expect(store.get("mercadona", "password")).toBe("prim");
  });

  it("refuses a name that is not an account name, and writes nothing", async () => {
    for (const bad of ["Maria", "my-work", "9lives", "", "a".repeat(25), 7]) {
      const response = await post("/api/modules/mercadona/credentials", { account: bad, values: { password: "x" } });
      expect(response.status, String(bad)).toBe(400);
    }
    expect(store.modules()).toEqual([]);
  });
});

describe("the connection test and the CLI login", () => {
  beforeEach(start);

  it("asks the CLI to check a second account with --account, and the primary without", async () => {
    store.set("mercadona", "password", "x", "maria");

    expect((await post("/api/modules/mercadona/check", { account: "maria" })).status).toBe(200);
    expect((await post("/api/modules/mercadona/check", {})).status).toBe(200);
    // An old client posts no body at all.
    expect((await realFetch(`${base}/api/modules/mercadona/check`, { method: "POST", headers })).status).toBe(200);

    const [second, primary, bare] = spawned();
    expect(second).toMatch(/^check mercadona --env-file \S+ --accounts-file \S+ --account maria$/);
    expect(primary).not.toMatch(/--account( |$)/);
    expect(bare).not.toMatch(/--account( |$)/);
  });

  it("treats the primary's own name as the primary", async () => {
    writeFileSync(accountsFile, JSON.stringify({ mercadona: { primary: "personal" } }));
    await post("/api/modules/mercadona/check", { account: "personal" });

    expect(spawned()[0]).not.toMatch(/--account( |$)/);
  });

  it("refuses to check an account nothing holds", async () => {
    const response = await post("/api/modules/mercadona/check", { account: "ghost" });

    expect(response.status).toBe(404);
    expect(spawned()).toEqual([]);
  });

  it("refuses a malformed account name before spawning anything", async () => {
    expect((await post("/api/modules/mercadona/check", { account: "No Good" })).status).toBe(400);
    expect(spawned()).toEqual([]);
  });

  it("allows one login per module and account: a second account signs in beside the first", async () => {
    const first = post("/api/modules/duin/login", { account: "maria" });
    await new Promise((wait) => setTimeout(wait, 300));

    const same = await post("/api/modules/duin/login", { account: "maria" });
    const other = await post("/api/modules/duin/login", { account: "work" });

    expect(same.status).toBe(409);
    expect(other.status).toBe(200);
    expect((await first).status).toBe(200);
    // Released afterwards, not leaked.
    expect((await post("/api/modules/duin/login", { account: "maria" })).status).toBe(200);
  });

  it("runs the CLI login for the account named", async () => {
    const response = await post("/api/modules/duin/login", { account: "maria" });

    expect(await response.json()).toEqual({ ok: true });
    expect(spawned()[0]).toMatch(/^login duin --accounts-file \S+ --account maria$/);
  });
});

describe("signing in from the browser for an account", () => {
  let exchanges: URLSearchParams[];

  beforeEach(async () => {
    exchanges = [];
    vi.stubGlobal("fetch", (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(input) === TOKEN_URL) {
        exchanges.push(new URLSearchParams(String(init?.body)));
        return Promise.resolve(new Response(JSON.stringify({ access_token: "a", refresh_token: "token-for-maria" })));
      }
      return realFetch(input, init);
    });
    await start();
  });

  const begin = async (body: unknown) => {
    const response = await post("/api/modules/gcal/oauth/start", body);
    return { response, url: new URL(((await response.clone().json()) as { url?: string }).url ?? "http://none.invalid") };
  };
  const callback = (state: string) =>
    realFetch(`${base}/oauth/callback?${new URLSearchParams({ code: "the-code", state })}`, { redirect: "manual" });

  it("reads that account's client id, and stores the refresh token under it", async () => {
    store.set("gcal", "clientId", "primary-client");
    store.set("gcal", "clientId", "maria-client", "maria");
    store.set("gcal", "clientSecret", "maria-secret", "maria");

    const { response, url } = await begin({ account: "maria" });
    expect(response.status).toBe(200);
    expect(url.searchParams.get("client_id")).toBe("maria-client");

    const done = await callback(url.searchParams.get("state") ?? "");

    expect(done.status).toBe(200);
    expect(exchanges[0]?.get("client_id")).toBe("maria-client");
    expect(exchanges[0]?.get("client_secret")).toBe("maria-secret");
    expect(store.get("gcal", "refreshToken", "maria")).toBe("token-for-maria");
    expect(store.get("gcal", "refreshToken")).toBeUndefined();
  });

  it("stores under the account the sign-in began for, even if the primary is renamed meanwhile", async () => {
    store.set("gcal", "clientId", "primary-client");
    const { url } = await begin({});

    writeFileSync(accountsFile, JSON.stringify({ gcal: { primary: "personal" } }));
    await callback(url.searchParams.get("state") ?? "");

    expect(store.get("gcal", "refreshToken")).toBe("token-for-maria");
    expect(store.accountsFor("gcal")).toEqual([]);
  });

  it("says the client id is missing for an account that has none, even when the primary has one", async () => {
    store.set("gcal", "clientId", "primary-client");

    const { response } = await begin({ account: "maria" });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "client_id_missing", field: "clientId" });
  });

  it("refuses a malformed account name", async () => {
    store.set("gcal", "clientId", "primary-client");
    expect((await begin({ account: "Bad Name" })).response.status).toBe(400);
  });
});

describe("adding, removing and naming accounts", () => {
  beforeEach(async () => {
    store.set("mercadona", "password", "prim");
    store.set("mercadona", "email", "m@example.test", "maria");
    store.set("mercadona", "password", "mar", "maria");
    await start();
  });

  it("accepts a free name and stores nothing: the account exists once a credential does", async () => {
    const response = await post("/api/modules/mercadona/accounts", { name: "work" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, name: "work" });
    expect(store.accountsFor("mercadona")).toEqual(["maria"]);

    await post("/api/modules/mercadona/credentials", { account: "work", values: { email: "w@example.test" } });
    expect(store.accountsFor("mercadona")).toEqual(["maria", "work"]);
    expect((await find("mercadona")).accounts.map((account) => account.name)).toEqual(["principal", "maria", "work"]);
  });

  it("refuses an invalid name, a duplicate and the primary's name", async () => {
    expect((await post("/api/modules/mercadona/accounts", { name: "Not Valid" })).status).toBe(400);
    expect((await post("/api/modules/mercadona/accounts", {})).status).toBe(400);

    const duplicate = await post("/api/modules/mercadona/accounts", { name: "maria" });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({ error: "account_exists" });

    const primary = await post("/api/modules/mercadona/accounts", { name: "principal" });
    expect(primary.status).toBe(409);
    expect(await primary.json()).toEqual({ error: "account_is_primary" });
  });

  it("keeps the unnamed primary called default while a stored account is already called principal", async () => {
    // Only an account that predates the new name can be in this state: asked
    // for now, "principal" is the primary's own name.
    store.set("mercadona", "email", "n@example.test", "principal");
    const accounts = (await find("mercadona")).accounts.map((account) => [account.name, account.primary]);
    expect(accounts).toEqual([
      ["default", true],
      ["maria", false],
      ["principal", false],
    ]);
    // `principal` is the named account now, and `default` still reaches the primary.
    expect(store.get("mercadona", "email", "principal")).toBe("n@example.test");
    await post("/api/modules/mercadona/credentials", { account: "default", values: { email: "p@example.test" } });
    expect(store.get("mercadona", "email")).toBe("p@example.test");
  });

  it("refuses default as the name of a new account, so the old name of the primary stays unambiguous", async () => {
    const response = await post("/api/modules/mercadona/accounts", { name: "default" });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "bad_account_name", message: expect.stringContaining("primary") });
  });

  it("refuses to rename the primary to default", async () => {
    const response = await post("/api/modules/mercadona/accounts/primary", { name: "default" });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "bad_account_name" });
    expect(readAccounts(accountsFile)).toEqual({});
  });

  it("stores default for the primary account, not under a new account called default", async () => {
    await post("/api/modules/mercadona/credentials", { account: "default", values: { email: "p@example.test" } });
    expect(store.accountsFor("mercadona")).toEqual(["maria"]);
    expect(store.get("mercadona", "email")).toBe("p@example.test");
  });

  it("forgets every field of a removed account and leaves the others", async () => {
    const response = await post("/api/modules/mercadona/accounts/remove", { account: "maria" });

    expect(response.status).toBe(200);
    expect(store.accountsFor("mercadona")).toEqual([]);
    expect(store.fieldsFor("mercadona", "maria")).toEqual([]);
    expect(store.get("mercadona", "password")).toBe("prim");
    expect(((await response.json()) as { modules: Listed[] }).modules.find((m) => m.id === "mercadona")?.accounts).toHaveLength(1);
  });

  it("drops the removed account's write grants and keeps its denies, so a later account of that name starts with none", async () => {
    const permissions = {
      mercadona: {
        deny: [{ account: "maria" }],
        allowWrites: [
          { tool: "add_to_cart", account: "maria" },
          { tool: "add_to_cart", account: "@primary" },
        ],
      },
    };
    writeFileSync(join(dir, "panel.json"), JSON.stringify({ enabled: ["mercadona"], permissions }));

    const response = await post("/api/modules/mercadona/accounts/remove", { account: "maria" });

    expect(response.status).toBe(200);
    expect(JSON.parse(readFileSync(join(dir, "panel.json"), "utf8")).permissions).toEqual({
      mercadona: { deny: [{ account: "maria" }], allowWrites: [{ tool: "add_to_cart", account: "@primary" }] },
    });
  });

  it("keeps the grants of an account that stays because its credentials also come from the environment file", async () => {
    writeFileSync(join(dir, "pontix.env"), "PONTIX_MERCADONA_EMAIL__MARIA=m@x.test\n");
    store.forget("mercadona", "email", "maria");
    const permissions = { mercadona: { allowWrites: [{ tool: "add_to_cart", account: "maria" }] } };
    writeFileSync(join(dir, "panel.json"), JSON.stringify({ enabled: [], permissions }));

    await post("/api/modules/mercadona/accounts/remove", { account: "maria" });

    expect(JSON.parse(readFileSync(join(dir, "panel.json"), "utf8")).permissions).toEqual(permissions);
  });

  it("refuses to remove an account while panel.json cannot be read, with the credentials untouched", async () => {
    writeFileSync(join(dir, "panel.json"), '{ "enabled": [], "permissions": { "mercadona": { "allowWrites": [');

    const response = await post("/api/modules/mercadona/accounts/remove", { account: "maria" });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "config_unreadable", file: "panel.json" });
    expect(store.accountsFor("mercadona")).toEqual(["maria"]);
    expect(store.get("mercadona", "password", "maria")).toBe("mar");
    expect(readFileSync(join(dir, "panel.json"), "utf8")).toContain('"allowWrites": [');
  });

  it("does not create or rewrite the config when there are no permissions to drop", async () => {
    await post("/api/modules/mercadona/accounts/remove", { account: "maria" });

    expect(() => readFileSync(join(dir, "panel.json"), "utf8")).toThrow();
  });

  it("refuses to remove an account that exists only in the environment file, naming the variables", async () => {
    writeFileSync(join(dir, "pontix.env"), "PONTIX_MERCADONA_EMAIL__LUCIA=l@x.test\nPONTIX_MERCADONA_PASSWORD__LUCIA=pw\n");
    const response = await post("/api/modules/mercadona/accounts/remove", { account: "lucia" });

    expect(response.status).toBe(409);
    const answer = (await response.json()) as { error: string; message: string };
    expect(answer.error).toBe("account_in_environment");
    expect(answer.message).toContain("PONTIX_MERCADONA_EMAIL__LUCIA");
    expect(answer.message).toContain("PONTIX_MERCADONA_PASSWORD__LUCIA");
    expect(answer.message).not.toContain("pw");
    expect(store.get("mercadona", "password", "maria")).toBe("mar");
  });

  it("forgets the stored part of an account that also has environment fields, and says the rest remains", async () => {
    writeFileSync(join(dir, "pontix.env"), "PONTIX_MERCADONA_EMAIL__MARIA=m@x.test\n");
    store.forget("mercadona", "email", "maria");
    const response = await post("/api/modules/mercadona/accounts/remove", { account: "maria" });

    expect(response.status).toBe(200);
    const answer = (await response.json()) as { ok: boolean; message?: string };
    expect(answer.message).toContain("PONTIX_MERCADONA_EMAIL__MARIA");
    expect(store.fieldsFor("mercadona", "maria")).toEqual([]);
  });

  it("will not remove the primary, nor an account that does not exist", async () => {
    expect((await post("/api/modules/mercadona/accounts/remove", { account: "principal" })).status).toBe(400);
    // The old name is the primary's too.
    expect((await post("/api/modules/mercadona/accounts/remove", { account: "default" })).status).toBe(400);
    expect((await post("/api/modules/mercadona/accounts/remove", { account: "ghost" })).status).toBe(404);
    expect(store.get("mercadona", "password")).toBe("prim");
  });

  it("names the primary account in accounts.json and moves no secret", async () => {
    const response = await post("/api/modules/mercadona/accounts/primary", { name: "personal" });

    expect(response.status).toBe(200);
    expect(readAccounts(accountsFile)).toEqual({ mercadona: { primary: "personal" } });
    expect(store.get("mercadona", "password")).toBe("prim");
    const listed = ((await response.json()) as { modules: Listed[] }).modules.find((m) => m.id === "mercadona");
    expect(listed?.accounts.map((account) => [account.name, account.primary])).toEqual([
      ["personal", true],
      ["maria", false],
    ]);
  });

  it("refuses a primary name another account already holds, and an invalid one", async () => {
    const taken = await post("/api/modules/mercadona/accounts/primary", { name: "maria" });
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({ error: "account_exists" });

    expect((await post("/api/modules/mercadona/accounts/primary", { name: "Bad Name" })).status).toBe(400);
    expect(readAccounts(accountsFile)).toEqual({});
  });

  it("answers 404 for a module nobody has", async () => {
    expect((await post("/api/modules/ghost/accounts", { name: "work" })).status).toBe(404);
  });

  it("holds every account change to the same front door as saving a credential", async () => {
    const noHeader = { "content-type": "application/json", cookie: headers["cookie"] ?? "" };
    for (const path of ["accounts", "accounts/remove", "accounts/primary"]) {
      const response = await post(`/api/modules/mercadona/${path}`, { name: "work", account: "maria" }, noHeader);
      expect(response.status, path).toBe(403);
    }
    expect((await post("/api/modules/mercadona/accounts/remove", { account: "maria" }, {})).status).toBe(401);
    expect(store.accountsFor("mercadona")).toEqual(["maria"]);
  });
});

describe("a panel with no credential store", () => {
  it("cannot add, remove or rename: renaming the primary needs the store too, for one rule", async () => {
    await start({ secrets: false });

    for (const path of ["accounts", "accounts/remove", "accounts/primary"]) {
      const response = await post(`/api/modules/mercadona/${path}`, { name: "work", account: "work" });
      expect(response.status, path).toBe(501);
    }
    expect(readAccounts(accountsFile)).toEqual({});
  });
});
