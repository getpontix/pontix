import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPanel } from "./server.js";

/**
 * `POST /api/modules/:id/permissions` and what `GET /api/modules` says of the
 * rules. The CLI is a script that prints a fixed `inspect`: no adapter is loaded.
 */
const PASSPHRASE = "a-long-enough-passphrase";

const INSPECT = {
  modules: [
    {
      id: "wallapop",
      displayName: "Wallapop",
      homepage: "https://wallapop.com",
      sourceKind: "private_api",
      category: "marketplace",
      credentials: [{ name: "token", env: "PONTIX_WALLAPOP_TOKEN", required: true, secret: true, description: "" }],
      tools: [
        { name: "wallapop_search_listings", readOnly: true, description: "Search." },
        { name: "wallapop_add_favorite", readOnly: false, description: "Adds a favourite." },
        { name: "wallapop_list_chats", readOnly: true, description: "Chats.", thirdPartyData: ["names"] },
      ],
    },
    {
      id: "solo",
      displayName: "Solo",
      homepage: "https://solo.example",
      sourceKind: "private_api",
      category: "other",
      credentials: [{ name: "token", env: "PONTIX_SOLO_TOKEN", required: true, secret: true, description: "" }],
      tools: [{ name: "solo_post", readOnly: false, description: "Posts." }],
    },
  ],
};

let dir: string;
let base: string;
let close: () => Promise<void>;
let headers: Record<string, string>;
const file = () => join(dir, "panel.json");
const stored = () => JSON.parse(readFileSync(file(), "utf8")) as Record<string, unknown>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pontix-permissions-"));
  writeFileSync(join(dir, "pontix.env"), "PONTIX_WALLAPOP_TOKEN=a\nPONTIX_WALLAPOP_TOKEN__WORK=b\nPONTIX_SOLO_TOKEN=c\n");
  const cli = join(dir, "fake-pontix");
  writeFileSync(cli, `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(INSPECT)}\nJSON\n`);
  chmodSync(cli, 0o755);
  writeFileSync(file(), JSON.stringify({ enabled: ["wallapop", "solo"], futureKey: { a: 1 } }));
  const { server, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: file(),
    sources: { cli, envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons"), accountsFile: join(dir, "accounts.json") },
    port: 0,
  });
  const address = await listen();
  base = `http://127.0.0.1:${address.port}`;
  close = () => new Promise((done) => server.close(() => done()));
  const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ passphrase: PASSPHRASE }) });
  const token = ((await login.json()) as { token: string }).token;
  headers = { "content-type": "application/json", cookie: (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "", "x-pontix-token": token };
});

afterEach(async () => {
  await close();
  rmSync(dir, { recursive: true, force: true });
});

const post = (body: unknown, id = "wallapop", over: Record<string, string> = headers) =>
  fetch(`${base}/api/modules/${id}/permissions`, { method: "POST", headers: over, body: JSON.stringify(body) });

interface Listed {
  modules: {
    id: string;
    accounts: { name: string; primary: boolean }[];
    permissions: { state: string; rules: { rule: unknown; reopens: string[] }[]; grants: unknown[] };
    tools: { name: string; access: { account: string; blocked: boolean; opened?: string; available?: boolean; flagUnknown?: boolean }[] }[];
  }[];
}
const list = async (): Promise<Listed["modules"][number]> =>
  ((await (await fetch(`${base}/api/modules`, { headers })).json()) as Listed).modules.find((m) => m.id === "wallapop") as Listed["modules"][number];
const accessOf = (module: Listed["modules"][number], tool: string, account: string) =>
  module.tools.find((t) => t.name === tool)?.access.find((a) => a.account === account);

describe("POST /api/modules/:id/permissions: the door", () => {
  it("requires a session", async () => {
    expect((await post({ op: "addDeny", access: "write" }, "wallapop", { "content-type": "application/json" })).status).toBe(401);
  });

  it("refuses a cookie without the header", async () => {
    const { "x-pontix-token": _token, ...cookieOnly } = headers;
    const response = await post({ op: "addDeny", access: "write" }, "wallapop", cookieOnly as Record<string, string>);
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: string }).error).toBe("csrf_check_failed");
  });

  it("refuses a body that is not exactly one operation", async () => {
    for (const body of [
      {},
      { op: "allowAll" },
      { op: "addDeny", access: "everything" },
      { op: "addDeny", tool: "" },
      { op: "addDeny", extra: 1 },
      { op: "addDeny", tool: 3 },
      { op: "addGrant", tool: "add_favorite", confirmed: true },
      { op: "addGrant", account: "work", confirmed: true },
      { op: "addGrant", tool: "add_favorite", account: "work", access: "write", confirmed: true },
      { op: "addGrant", tool: "add_favorite", account: "work", confirmed: "yes" },
    ]) {
      expect((await post(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(stored()).toEqual({ enabled: ["wallapop", "solo"], futureKey: { a: 1 } });
  });

  it("refuses a grant that does not carry the owner's confirmation", async () => {
    for (const confirmed of [undefined, false]) {
      const response = await post({ op: "addGrant", tool: "add_favorite", account: "work", ...(confirmed === undefined ? {} : { confirmed }) });
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: string }).error).toBe("confirmation_required");
    }
    expect(stored()["permissions"]).toBeUndefined();
  });

  it("answers 404 for a module, tool or account that is not installed", async () => {
    expect((await post({ op: "addDeny", access: "write" }, "nothing")).status).toBe(404);
    expect((await post({ op: "addDeny", tool: "nope" })).status).toBe(404);
    // The qualified name is not a stored name.
    expect((await post({ op: "addDeny", tool: "wallapop_add_favorite" })).status).toBe(404);
    expect((await post({ op: "addDeny", account: "ghost" })).status).toBe(404);
    expect((await post({ op: "addGrant", tool: "nope", account: "work", confirmed: true })).status).toBe(404);
    expect((await post({ op: "addGrant", tool: "add_favorite", account: "ghost", confirmed: true })).status).toBe(404);
    expect(stored()["permissions"]).toBeUndefined();
  });

  it("refuses a grant for a tool that only reads", async () => {
    const response = await post({ op: "addGrant", tool: "search_listings", account: "work", confirmed: true });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe("not_a_write_tool");
  });
});

describe("denies", () => {
  it("adds a block, keeps the rest of the file, and does not add it twice", async () => {
    expect((await post({ op: "addDeny", access: "write", account: "work" })).status).toBe(200);
    expect((await post({ op: "addDeny", access: "write", account: "work" })).status).toBe(200);
    expect((await post({ op: "addDeny", tool: "search_listings" })).status).toBe(200);

    expect(stored()).toEqual({
      enabled: ["wallapop", "solo"],
      futureKey: { a: 1 },
      permissions: { wallapop: { deny: [{ access: "write", account: "work" }, { tool: "search_listings" }] } },
    });
  });

  it("stores the primary as @primary, however it is asked for", async () => {
    await post({ op: "addDeny", tool: "search_listings", account: "principal" });
    await post({ op: "addDeny", tool: "add_favorite", account: "@primary" });

    expect((stored()["permissions"] as any).wallapop.deny).toEqual([
      { tool: "search_listings", account: "@primary" },
      { tool: "add_favorite", account: "@primary" },
    ]);
  });

  it("removes exactly the rule asked for, and the empty entry with it", async () => {
    await post({ op: "addDeny", access: "read" });
    await post({ op: "addDeny", access: "write" });

    expect((await post({ op: "removeDeny", access: "read" })).status).toBe(200);
    expect((stored()["permissions"] as any).wallapop.deny).toEqual([{ access: "write" }]);
    await post({ op: "removeDeny", access: "write" });
    expect("permissions" in stored()).toBe(false);
    expect(stored()["futureKey"]).toEqual({ a: 1 });
  });

  it("removes a hand-written rule that names nothing installed, and says when none matches", async () => {
    writeFileSync(file(), JSON.stringify({ enabled: [], permissions: { wallapop: { deny: [{ tool: "gone", account: "old" }] } } }));

    expect((await post({ op: "removeDeny", tool: "gone" })).status).toBe(404);
    expect((await post({ op: "removeDeny", tool: "gone", account: "old" })).status).toBe(200);
    expect("permissions" in stored()).toBe(false);
  });

  it("refuses to guess between two identical hand-written rules", async () => {
    const permissions = { wallapop: { deny: [{ access: "write" }, { access: "write" }] } };
    writeFileSync(file(), JSON.stringify({ enabled: [], permissions }));

    const response = await post({ op: "removeDeny", access: "write" });

    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toBe("ambiguous_rule");
    expect(stored()["permissions"]).toEqual(permissions);
  });
});

describe("write grants", () => {
  it("stores one grant with the date the server gives it, for the primary as @primary", async () => {
    const before = Date.now();
    const response = await post({ op: "addGrant", tool: "add_favorite", account: "principal", confirmed: true });
    expect(response.status).toBe(200);
    await post({ op: "addGrant", tool: "add_favorite", account: "work", confirmed: true });
    await post({ op: "addGrant", tool: "add_favorite", account: "work", confirmed: true });

    const grants = (stored()["permissions"] as any).wallapop.allowWrites as { tool: string; account: string; confirmedAt: string }[];
    expect(grants.map(({ tool, account }) => ({ tool, account }))).toEqual([
      { tool: "add_favorite", account: "@primary" },
      { tool: "add_favorite", account: "work" },
    ]);
    expect(Date.parse(grants[0]?.confirmedAt ?? "")).toBeGreaterThanOrEqual(before);
    const module = await list();
    expect(accessOf(module, "wallapop_add_favorite", "principal")?.opened).toBe("grant");
    expect(accessOf(module, "wallapop_add_favorite", "work")?.opened).toBe("grant");
    expect(accessOf(module, "wallapop_search_listings", "work")?.opened).toBeUndefined();
  });

  it("does not take a client's confirmedAt", async () => {
    expect((await post({ op: "addGrant", tool: "add_favorite", account: "work", confirmed: true, confirmedAt: "2000-01-01" })).status).toBe(400);
  });

  it("revokes one grant and leaves the other", async () => {
    await post({ op: "addGrant", tool: "add_favorite", account: "principal", confirmed: true });
    await post({ op: "addGrant", tool: "add_favorite", account: "work", confirmed: true });

    expect((await post({ op: "removeGrant", tool: "add_favorite", account: "@primary" })).status).toBe(200);

    expect(((stored()["permissions"] as any).wallapop.allowWrites as { account: string }[]).map((g) => g.account)).toEqual(["work"]);
    expect((await post({ op: "removeGrant", tool: "add_favorite", account: "@primary" })).status).toBe(404);
  });

  it("takes back every copy of a grant that a hand edit wrote twice", async () => {
    const twice = { tool: "add_favorite", account: "work" };
    writeFileSync(file(), JSON.stringify({ enabled: [], permissions: { wallapop: { allowWrites: [twice, { ...twice, confirmedAt: "2026-01-01" }] } } }));

    expect((await post({ op: "removeGrant", tool: "add_favorite", account: "work" })).status).toBe(200);
    expect("permissions" in stored()).toBe(false);
  });

  it("keeps showing the right account for @primary when the primary is renamed", async () => {
    await post({ op: "addGrant", tool: "add_favorite", account: "principal", confirmed: true });
    writeFileSync(join(dir, "accounts.json"), JSON.stringify({ wallapop: { primary: "casa" } }));

    const module = await list();

    expect(module.accounts.find((account) => account.primary)?.name).toBe("casa");
    expect(accessOf(module, "wallapop_add_favorite", "casa")?.opened).toBe("grant");
    expect(accessOf(module, "wallapop_add_favorite", "work")?.opened).toBeUndefined();
  });

  it("shows a write that the server's --allow-writes opens as the flag's, not the panel's", async () => {
    writeFileSync(join(dir, "status.json"), JSON.stringify({ allowWrites: ["wallapop:work"], events: [] }));

    const module = await list();

    expect(accessOf(module, "wallapop_add_favorite", "work")?.opened).toBe("flag");
    expect(accessOf(module, "wallapop_add_favorite", "principal")?.opened).toBeUndefined();
  });

  it("matches --allow-writes against what the server bound at start, not the primary's current name", async () => {
    // The server started when the primary was called `casa`; it is `principal` now.
    writeFileSync(
      join(dir, "status.json"),
      JSON.stringify({
        allowWrites: ["wallapop:casa"],
        modules: [{ id: "wallapop", writeBinding: { primary: "casa", legacyDefault: false } }],
        events: [],
      }),
    );

    const module = await list();

    expect(accessOf(module, "wallapop_add_favorite", "principal")?.opened).toBe("flag");
    expect(accessOf(module, "wallapop_add_favorite", "work")?.opened).toBeUndefined();
  });

  it("keeps unknown as unknown when a running server does not say what --allow-writes opens", async () => {
    // No pid: a report whose server cannot be told apart from a running one.
    writeFileSync(join(dir, "status.json"), JSON.stringify({ events: [] }));
    await post({ op: "addDeny", access: "write" });

    const module = await list();

    expect(accessOf(module, "wallapop_add_favorite", "work")?.flagUnknown).toBe(true);
    expect(accessOf(module, "wallapop_add_favorite", "work")?.available).toBe(false);
    // Reads have no flag to wonder about.
    expect(accessOf(module, "wallapop_get_profile", "work")?.flagUnknown).toBeUndefined();
    // So unblocking still warns: the flag may be what opens it.
    expect(module.permissions.rules).toEqual([{ rule: { access: "write" }, reopens: ["add_favorite"] }]);
  });

  it("is as before when no server is running: a stopped one's report, or none, opens nothing", async () => {
    await post({ op: "addDeny", access: "write" });

    // No report at all.
    const none = await list();
    expect(accessOf(none, "wallapop_add_favorite", "work")?.flagUnknown).toBeUndefined();
    expect(none.permissions.rules).toEqual([{ rule: { access: "write" }, reopens: [] }]);

    // A report whose process is gone.
    writeFileSync(join(dir, "status.json"), JSON.stringify({ pid: 2 ** 22 + 12345, events: [] }));
    const stopped = await list();
    expect(accessOf(stopped, "wallapop_add_favorite", "work")?.flagUnknown).toBeUndefined();
  });

  it("does not call the flag unknown when the server reported it, whatever it says", async () => {
    writeFileSync(join(dir, "status.json"), JSON.stringify({ allowWrites: false, events: [] }));

    expect(accessOf(await list(), "wallapop_add_favorite", "work")?.flagUnknown).toBeUndefined();
  });
});

describe("what the page is told", () => {
  it("says what removing a block would let through when a grant or the flag opens it", async () => {
    await post({ op: "addGrant", tool: "add_favorite", account: "work", confirmed: true });
    await post({ op: "addDeny", access: "write" });
    await post({ op: "addDeny", access: "read" });

    const { permissions } = await list();

    expect(permissions.state).toBe("ok");
    expect(permissions.rules).toEqual([
      { rule: { access: "write" }, reopens: ["add_favorite"] },
      { rule: { access: "read" }, reopens: [] },
    ]);
    const module = await list();
    expect(accessOf(module, "wallapop_add_favorite", "work")).toEqual({ account: "work", blocked: true, opened: "grant", available: false, blockedBy: [0] });
  });

  it("marks a rule or grant that names a tool the connector does not have, and only that", async () => {
    writeFileSync(
      file(),
      JSON.stringify({
        enabled: [],
        permissions: {
          wallapop: {
            deny: [{ tool: "search_listings" }, { tool: "wallapop_search_listings" }, { tool: "serach_listings" }, { access: "write" }],
            allowWrites: [{ tool: "add_favorite", account: "work" }, { tool: "wallapop_add_favorite", account: "work" }, { tool: "gone", account: "work" }],
          },
        },
      }),
    );

    const { permissions } = await list();

    expect(permissions.rules.map((rule) => "matchesNoTool" in rule)).toEqual([false, false, true, false]);
    expect((permissions.grants as { tool: string; matchesNoTool?: true }[]).map((grant) => [grant.tool, grant.matchesNoTool === true])).toEqual([
      ["add_favorite", false],
      // A grant takes the tool's own name only, as the engine does.
      ["wallapop_add_favorite", true],
      ["gone", true],
    ]);
  });

  it("says a connector is blocked and refuses every edit when its rules cannot be read, writing nothing", async () => {
    const body = { enabled: ["wallapop"], permissions: { wallapop: { deny: "all", allowWrites: [] } } };
    writeFileSync(file(), JSON.stringify(body));
    const before = readFileSync(file(), "utf8");

    expect((await list()).permissions.state).toBe("unreadable");
    expect(accessOf(await list(), "wallapop_search_listings", "work")?.blocked).toBe(true);
    for (const edit of [
      { op: "addDeny", access: "write" },
      { op: "removeDeny", access: "write" },
      { op: "addGrant", tool: "add_favorite", account: "work", confirmed: true },
      { op: "removeGrant", tool: "add_favorite", account: "work" },
    ]) {
      const response = await post(edit);
      expect(response.status, JSON.stringify(edit)).toBe(409);
      expect(((await response.json()) as { error: string }).error).toBe("permissions_unreadable");
    }
    expect(readFileSync(file(), "utf8")).toBe(before);
  });

  it("treats a permissions value that is not an object as blocking everything", async () => {
    writeFileSync(file(), JSON.stringify({ enabled: ["wallapop"], permissions: [] }));

    expect((await list()).permissions.state).toBe("unreadable");
    expect((await post({ op: "addDeny", access: "write" })).status).toBe(409);
  });

  it("edits one connector although another one's entry cannot be read, and leaves that entry alone", async () => {
    const solo = { deny: 3 };
    writeFileSync(file(), JSON.stringify({ enabled: [], permissions: { solo } }));

    expect((await post({ op: "addDeny", access: "write" })).status).toBe(200);

    expect((stored()["permissions"] as any).solo).toEqual(solo);
  });

  it("keeps a grant it cannot read when it edits the list next to it", async () => {
    const broken = { tool: "add_favorite", acount: "work" };
    writeFileSync(file(), JSON.stringify({ enabled: [], permissions: { wallapop: { allowWrites: [broken] } } }));

    await post({ op: "addGrant", tool: "add_favorite", account: "work", confirmed: true });

    expect((stored()["permissions"] as any).wallapop.allowWrites[0]).toEqual(broken);
    expect((stored()["permissions"] as any).wallapop.allowWrites).toHaveLength(2);
  });

  it("locks the editing, without blocking, when the grants are not a list", async () => {
    writeFileSync(file(), JSON.stringify({ enabled: [], permissions: { wallapop: { allowWrites: {} } } }));

    const module = await list();

    expect(module.permissions.state).toBe("locked");
    expect(accessOf(module, "wallapop_search_listings", "work")?.blocked).toBe(false);
    expect((await post({ op: "addGrant", tool: "add_favorite", account: "work", confirmed: true })).status).toBe(409);
  });

  it("refuses with config_unreadable when panel.json itself cannot be read", async () => {
    writeFileSync(file(), "{not json");

    const response = await post({ op: "addDeny", access: "write" });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "config_unreadable" });
    expect(readFileSync(file(), "utf8")).toBe("{not json");
  });

  it("acts on one account, so a single-account connector's grant is for that account", async () => {
    expect((await post({ op: "addGrant", tool: "post", account: "@primary", confirmed: true }, "solo")).status).toBe(200);
    expect((stored()["permissions"] as any).solo.allowWrites[0]).toMatchObject({ tool: "post", account: "@primary" });
  });
});
