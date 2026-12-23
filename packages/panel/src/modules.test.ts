import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accountArgs, checkModule, listModules, loginModule, readCliInstall, type Sources } from "./modules.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-modules-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A stand-in CLI whose body is the given shell script. */
function sources(script: string): Sources {
  const cli = join(dir, "fake-pontix");
  writeFileSync(cli, `#!/bin/sh\n${script}\n`);
  chmodSync(cli, 0o755);
  return { cli, envFile: join(dir, "pontix.env"), statusFile: join(dir, "status.json"), iconDir: join(dir, "icons") };
}

describe("loginModule", () => {
  it("reports success when the CLI exits 0, and passes `login <id>` only", async () => {
    const result = await loginModule("wallapop", sources('[ "$*" = "login wallapop" ] || exit 2\necho "Signed in. Stored refreshToken for $2."'));

    expect(result).toEqual({ ok: true });
  });

  it("returns the CLI's printed failure line when it exits non-zero", async () => {
    const result = await loginModule(
      "wallapop",
      sources('echo "The sign-in was not completed: timed out"\nexit 1'),
    );

    expect(result).toEqual({ ok: false, message: "The sign-in was not completed: timed out" });
  });

  it("returns only the final line when the CLI prints progress before failing", async () => {
    const result = await loginModule(
      "wallapop",
      sources('echo "Opening a browser…"\necho "Waiting for the SMS code"\necho "The sign-in was not completed: timed out"\nexit 1'),
    );

    expect(result).toEqual({ ok: false, message: "The sign-in was not completed: timed out" });
  });

  it("returns the error on stderr over the progress printed before it", async () => {
    const result = await loginModule(
      "wallapop",
      sources('echo "The sign-in opens in the sign-in browser"\necho "Could not reach the sign-in browser" >&2\nexit 1'),
    );

    expect(result).toEqual({ ok: false, message: "Could not reach the sign-in browser" });
  });

  it("falls back to stderr, then to a generic message", async () => {
    expect(await loginModule("w", sources("echo boom >&2\nexit 1"))).toEqual({ ok: false, message: "boom" });
    expect(await loginModule("w", sources("exit 1"))).toEqual({
      ok: false,
      message: "The sign-in did not complete.",
    });
  });
});

describe("what the CLI is asked for an account", () => {
  const base = (over: Partial<Sources> = {}): Sources => ({ ...sources("exit 0"), ...over });

  it("adds --account for a named account and nothing for the primary", () => {
    expect(accountArgs(base(), "wallapop", "maria")).toEqual(["--account", "maria"]);
    expect(accountArgs(base(), "wallapop", undefined)).toEqual([]);
    // The primary's name is the primary, whatever it is called.
    expect(accountArgs(base(), "wallapop", "principal")).toEqual([]);
    expect(accountArgs(base(), "wallapop", "default")).toEqual([]);
  });

  it("recognises the primary by the name accounts.json gives it", () => {
    const accountsFile = join(dir, "accounts.json");
    writeFileSync(accountsFile, JSON.stringify({ wallapop: { primary: "personal" } }));

    expect(accountArgs(base({ accountsFile }), "wallapop", "personal")).toContain("--accounts-file");
    expect(accountArgs(base({ accountsFile }), "wallapop", "personal")).not.toContain("--account");
    // The old name of the primary is the primary too, however it is called now.
    expect(accountArgs(base({ accountsFile }), "wallapop", "default")).toEqual(["--accounts-file", accountsFile]);
    expect(accountArgs(base({ accountsFile }), "wallapop", "principal")).toEqual([
      "--accounts-file",
      accountsFile,
      "--account",
      "principal",
    ]);
  });

  it("passes the accounts file only when it is not where the CLI looks by itself", () => {
    const previous = process.env["PONTIX_ACCOUNTS_FILE"];
    process.env["PONTIX_ACCOUNTS_FILE"] = join(dir, "same.json");
    try {
      expect(accountArgs(base({ accountsFile: join(dir, "same.json") }), "w", "maria")).toEqual(["--account", "maria"]);
      expect(accountArgs(base({ accountsFile: join(dir, "other.json") }), "w", "maria")).toEqual([
        "--accounts-file",
        join(dir, "other.json"),
        "--account",
        "maria",
      ]);
    } finally {
      if (previous === undefined) delete process.env["PONTIX_ACCOUNTS_FILE"];
      else process.env["PONTIX_ACCOUNTS_FILE"] = previous;
    }
  });

  it("reaches the spawned command line for check and login", async () => {
    const seen = join(dir, "argv");
    const cli = sources(`echo "$*" > "${seen}"\necho '{"module":"w","ok":true}'`);

    await checkModule("w", cli, "maria");
    expect(readFileSync(seen, "utf8").trim()).toBe(`check w --env-file ${cli.envFile} --account maria`);
    await loginModule("w", cli, "maria");
    expect(readFileSync(seen, "utf8").trim()).toBe("login w --account maria");
  });

  it("keeps the code of a failed check, which is what opens the Pontix browser on a signed-out connector", async () => {
    // `pontix check` prints its verdict and exits 1 when the connector cannot be used.
    const cli = sources(`echo '{"module":"w","ok":false,"stage":"login","code":"auth_required","problem":"sign in"}'\nexit 1`);

    expect(await checkModule("w", cli)).toEqual({ module: "w", ok: false, code: "auth_required", problem: "sign in", stage: "login" });
  });
});

describe("listModules: what a login produces", () => {
  const inspect = {
    modules: [
      {
        id: "chat",
        displayName: "Chat",
        homepage: "https://example.test",
        sourceKind: "official_api",
        category: "messaging",
        interactiveLogin: true,
        credentials: [
          { name: "apiId", env: "PONTIX_CHAT_API_ID", required: true, secret: false },
          { name: "session", env: "PONTIX_CHAT_SESSION", required: true, secret: true, setBy: "login" },
          { name: "odd", env: "PONTIX_CHAT_ODD", required: false, secret: false, setBy: "typed" },
          { name: "baseUrl", env: "PONTIX_CHAT_BASE_URL", required: false, secret: false, testOnly: true },
        ],
        tools: [],
      },
      {
        id: "plain",
        displayName: "Plain",
        homepage: "https://example.test",
        sourceKind: "official_api",
        category: "other",
        credentials: [],
        tools: [],
      },
    ],
  };

  it("carries the login marker and the interactive-login flag, and only the known marker", async () => {
    const modules = await listModules({ enabled: [] }, sources(`cat <<'EOF'\n${JSON.stringify(inspect)}\nEOF`));
    const chat = modules.find((m) => m.id === "chat");

    expect(chat?.interactiveLogin).toBe(true);
    expect(chat?.credentials.map((f) => [f.name, f.setBy])).toEqual([
      ["apiId", undefined],
      ["session", "login"],
      // An unknown marker from another process is dropped, not passed on.
      ["odd", undefined],
    ]);
    expect(chat?.accounts[0]?.credentials.find((f) => f.name === "session")?.setBy).toBe("login");
    expect(modules.find((m) => m.id === "plain")).not.toHaveProperty("interactiveLogin");
  });

  it("carries the server-address marker, and only the one known marker", async () => {
    const withUrl = {
      modules: [
        {
          ...inspect.modules[0],
          id: "ci",
          credentials: [
            { name: "serverUrl", env: "PONTIX_CI_SERVER_URL", required: true, secret: false, kind: "serverUrl" },
            { name: "token", env: "PONTIX_CI_TOKEN", required: true, secret: true, kind: "somethingElse" },
          ],
        },
      ],
    };
    const [ci] = await listModules({ enabled: [] }, sources(`cat <<'EOF'\n${JSON.stringify(withUrl)}\nEOF`));
    expect(ci?.credentials.map((field) => [field.name, field.kind])).toEqual([
      ["serverUrl", "serverUrl"],
      ["token", undefined],
    ]);
    expect(ci?.accounts[0]?.credentials.find((field) => field.name === "serverUrl")?.kind).toBe("serverUrl");
  });

  it("carries the browser-login flag only where the connector signs in through a browser", async () => {
    const withBrowser = {
      modules: [{ ...inspect.modules[0], id: "shop", browserLogin: true }, inspect.modules[0], inspect.modules[1]],
    };
    const modules = await listModules({ enabled: [] }, sources(`cat <<'EOF'\n${JSON.stringify(withBrowser)}\nEOF`));

    expect(modules.find((m) => m.id === "shop")?.browserLogin).toBe(true);
    // A QR or code login is interactive too, and must not open the browser.
    expect(modules.find((m) => m.id === "chat")).not.toHaveProperty("browserLogin");
  });

  it("carries a valid human check, and drops one that is not valid for the connector's origins", async () => {
    const origin = "https://www.shop.test";
    const withCheck = {
      modules: [
        { ...inspect.modules[0], id: "shop", credentials: [], browserOrigins: [origin], humanCheck: { url: `${origin}/challenge`, cookie: "cf_clearance" } },
        { ...inspect.modules[0], id: "withaccount", browserOrigins: [origin], humanCheck: { url: `${origin}/challenge`, cookie: "cf_clearance" } },
        { ...inspect.modules[0], id: "withlogin", credentials: [], browserLogin: true, browserOrigins: [origin], humanCheck: { url: `${origin}/challenge`, cookie: "cf_clearance" } },
        { ...inspect.modules[0], id: "elsewhere", credentials: [], browserOrigins: [origin], humanCheck: { url: "https://other.test/", cookie: "cf_clearance" } },
        { ...inspect.modules[0], id: "noorigins", credentials: [], humanCheck: { url: `${origin}/challenge`, cookie: "cf_clearance" } },
        inspect.modules[1],
      ],
    };
    const modules = await listModules({ enabled: [] }, sources(`cat <<'EOF'\n${JSON.stringify(withCheck)}\nEOF`));

    expect(modules.find((m) => m.id === "shop")?.humanCheck).toEqual({ url: `${origin}/challenge`, cookie: "cf_clearance" });
    expect(modules.find((m) => m.id === "withaccount")).not.toHaveProperty("humanCheck");
    expect(modules.find((m) => m.id === "withlogin")).not.toHaveProperty("humanCheck");
    expect(modules.find((m) => m.id === "elsewhere")).not.toHaveProperty("humanCheck");
    expect(modules.find((m) => m.id === "noorigins")).not.toHaveProperty("humanCheck");
    expect(modules.find((m) => m.id === "plain")).not.toHaveProperty("humanCheck");
  });

  it("leaves a test-only field out of the module and of every account", async () => {
    const modules = await listModules({ enabled: [] }, sources(`cat <<'EOF'\n${JSON.stringify(inspect)}\nEOF`));
    const chat = modules.find((m) => m.id === "chat");

    expect(chat?.credentials.map((f) => f.name)).not.toContain("baseUrl");
    expect(chat?.accounts.flatMap((a) => a.credentials.map((f) => f.name))).not.toContain("baseUrl");
  });
});

describe("readCliInstall", () => {
  it("reads an npm install with an absolute root, and a checkout", () => {
    expect(readCliInstall({ install: "npm", installRoot: "/opt/app" })).toEqual({ install: "npm", installRoot: "/opt/app" });
    expect(readCliInstall({ install: "checkout", installRoot: null })).toEqual({ install: "checkout" });
  });

  it("claims nothing for anything else another process might print", () => {
    for (const value of [
      undefined,
      null,
      "npm",
      { install: "npm", installRoot: "relative/app" },
      { install: "npm", installRoot: "/opt/\0app" },
      { install: "npm" },
      { install: "npm", installRoot: null },
      { install: "npm", installRoot: 7 },
      { install: "pnpm", installRoot: "/opt/app" },
      { installRoot: "/opt/app" },
    ]) {
      expect(readCliInstall(value), JSON.stringify(value)).toBeUndefined();
    }
  });
});

describe("listModules: the module layer", () => {
  const base = { displayName: "A", homepage: "https://example.test", sourceKind: "official_api", category: "other", credentials: [], tools: [] };
  const read = (modules: unknown[]) =>
    listModules({ enabled: [] }, sources(`cat <<'EOF'\n${JSON.stringify({ modules })}\nEOF`));

  it("carries install layer with the running version and the one kept to go back to", async () => {
    const [module] = await read([{ ...base, id: "a", version: "0.5.0", install: "layer", previousVersion: "0.4.0" }]);
    expect(module).toMatchObject({ install: "layer", version: "0.5.0", previousVersion: "0.4.0" });
  });

  it("drops an unreadable previous version, and never carries one for another install kind", async () => {
    const [layer, npm] = await read([
      { ...base, id: "a", version: "0.5.0", install: "layer", previousVersion: "not a version" },
      { ...base, id: "b", version: "0.5.0", install: "npm", previousVersion: "0.4.0" },
    ]);
    expect(layer).toMatchObject({ install: "layer" });
    expect(layer).not.toHaveProperty("previousVersion");
    expect(npm).not.toHaveProperty("previousVersion");
  });

  it("carries layerOnly for a layer connector nothing else provides, and for nothing else", async () => {
    const [only, baked, npm, loose] = await read([
      { ...base, id: "a", version: "0.5.0", install: "layer", layerOnly: true },
      { ...base, id: "b", version: "0.5.0", install: "layer", previousVersion: "0.4.0" },
      { ...base, id: "c", version: "0.5.0", install: "npm", layerOnly: true },
      { ...base, id: "d", version: "0.5.0", install: "layer", layerOnly: "yes" },
    ]);
    expect(only).toMatchObject({ install: "layer", layerOnly: true });
    expect(only).not.toHaveProperty("previousVersion");
    expect(baked).not.toHaveProperty("layerOnly");
    expect(npm).not.toHaveProperty("layerOnly");
    expect(loose).not.toHaveProperty("layerOnly");
  });
});

describe("listModules: description", () => {
  const base = { displayName: "A", homepage: "https://example.test", sourceKind: "official_api", category: "other", credentials: [], tools: [] };
  const read = (modules: unknown[]) =>
    listModules({ enabled: [] }, sources(`cat <<'EOF'\n${JSON.stringify({ modules })}\nEOF`));

  it("carries the adapter's description, trimmed and capped", async () => {
    const [a, b] = await read([
      { ...base, id: "a", description: "  Weekly shop.  " },
      { ...base, id: "b", description: "x".repeat(400) },
    ]);
    expect(a?.description).toBe("Weekly shop.");
    expect(b?.description).toHaveLength(300);
  });

  it("drops one that is missing, blank or not a string", async () => {
    const modules = await read([
      { ...base, id: "a" },
      { ...base, id: "b", description: "   " },
      { ...base, id: "c", description: 5 },
    ]);
    for (const module of modules) expect(module).not.toHaveProperty("description");
  });
});

describe("listModules: descriptions", () => {
  const base = { displayName: "A", homepage: "https://example.test", sourceKind: "official_api", category: "other", credentials: [], tools: [] };
  const read = (modules: unknown[]) =>
    listModules({ enabled: [] }, sources(`cat <<'EOF'\n${JSON.stringify({ modules })}\nEOF`));

  it("carries the per-locale sentences, validated", async () => {
    const [a] = await read([{ ...base, id: "a", descriptions: { en: " Weekly shop. ", es: "Compra.", ES: "bad", fr: "" } }]);
    expect(a?.descriptions).toEqual({ en: "Weekly shop.", es: "Compra." });
  });

  it("leaves it out when missing or malformed", async () => {
    const modules = await read([
      { ...base, id: "a" },
      { ...base, id: "b", descriptions: "Weekly shop." },
      { ...base, id: "c", descriptions: { es: 5 } },
    ]);
    for (const module of modules) expect(module).not.toHaveProperty("descriptions");
  });
});
