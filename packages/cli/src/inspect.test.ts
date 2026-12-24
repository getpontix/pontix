import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { plantInstalledFixture } from "./testing/installed-fixtures.js";

const run = promisify(execFile);

/** What a connector that cannot be loaded at all does when Node reaches it. */
const BROKEN = `throw new Error("this connector is broken");\n`;

/**
 * `pontix inspect` is a contract, not a convenience.
 *
 * The panel reads it to list connectors and never imports adapter code, so a
 * field silently dropped here becomes a blank label there — and the panel's own
 * tests cannot catch it, because they run against a stand-in CLI.
 */
describe("pontix inspect", () => {
  it("declares every field a catalogue needs, for every installed adapter", async () => {
    const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
    const parsed = JSON.parse(stdout) as {
      modules: { id: string; displayName: string; homepage: string; sourceKind: string; category: string }[];
    };

    expect(parsed.modules.length).toBeGreaterThan(0);
    for (const module of parsed.modules) {
      for (const field of ["id", "displayName", "homepage", "sourceKind", "category"] as const) {
        // A category is what lets the panel group connectors without keeping its
        // own table of service ids, which was the defect this replaced.
        expect(module[field], `${module.id}.${field}`).toBeTruthy();
      }
    }
  });

  it("reports package, version and install kind for every module", async () => {
    const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
    const modules = (
      JSON.parse(stdout) as { modules: { id: string; package: string; version: string | null; install: string; installRoot: string | null }[] }
    ).modules;

    for (const module of modules) {
      expect(module.package).toBe(`@pontix/adapter-${module.id}`);
      expect(module.version, `${module.id}.version`).toMatch(/^\d+\.\d+\.\d+/);
      // This test runs inside the monorepo, where every connector is a workspace
      // directory even when reached through a node_modules symlink.
      expect(module.install).toBe("checkout");
      expect(module.installRoot, `${module.id}.installRoot`).toBeNull();
    }
  });

  it("reports each adapter's declared icon URL, https and raster only", async () => {
    const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
    const modules = (JSON.parse(stdout) as { modules: { id: string; icon?: string }[] }).modules;

    for (const module of modules) {
      expect(module.icon, `${module.id}.icon`).toMatch(/^https:\/\/[^\s]+\.(png|ico|webp|jpe?g)(\?[^\s]*)?$/i);
    }
  });

  it("reports each adapter's own declared category", async () => {
    const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
    const byId = new Map(
      (JSON.parse(stdout) as { modules: { id: string; category: string }[] }).modules.map((m) => [
        m.id,
        m.category,
      ]),
    );

    expect(byId.get("mercadona")).toBe("supermarket");
    expect(byId.get("gcal")).toBe("calendar");
  });

  it("reports the country a connector declares, and omits the one that has none", async () => {
    const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
    const byId = new Map(
      (JSON.parse(stdout) as { modules: { id: string; country?: string }[] }).modules.map((m) => [
        m.id,
        m,
      ]),
    );

    expect(byId.get("mercadona")?.country).toBe("ES");
    // Google Calendar is not national. A missing
    // country is the declaration, so a catalogue that filters by one must not
    // read it as a field nobody filled in.
    expect(byId.get("gcal")).not.toHaveProperty("country");
  });

  it("says which connectors sign in interactively and which fields that login produces", async () => {
    const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
    const byId = new Map(
      (
        JSON.parse(stdout) as {
          modules: { id: string; interactiveLogin?: unknown; credentials: { name: string; setBy?: string }[] }[];
        }
      ).modules.map((m) => [m.id, m]),
    );

    const telegram = byId.get("telegram");
    expect(telegram?.interactiveLogin).toBe(true);
    expect(telegram?.credentials.filter((f) => f.setBy === "login").map((f) => f.name)).toEqual(["apiId", "apiHash", "session"]);
    // A browser sign-in declared as data is driven by `pontix login --io=json` the same way.
    expect(byId.get("mercadona")?.interactiveLogin).toBe(true);
    expect((byId.get("mercadona") as { browserLogin?: unknown } | undefined)?.browserLogin).toBe(true);
    expect((telegram as { browserLogin?: unknown } | undefined)?.browserLogin).toBeUndefined();
    expect(byId.get("mercadona")?.credentials.filter((f) => f.setBy === "login").map((f) => f.name)).toEqual(["refreshToken"]);
  });

  it("reports a connector's browser sign-in declaration, and omits it where there is none", async () => {
    const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
    const byId = new Map(
      (JSON.parse(stdout) as { modules: { id: string; oauth?: unknown }[] }).modules.map((m) => [m.id, m]),
    );

    // Emitted as declared: the panel runs the flow from this and nothing else,
    // so a renamed or dropped member here is a sign-in that cannot start.
    expect(byId.get("gcal")?.oauth).toEqual({
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      scopes: ["https://www.googleapis.com/auth/calendar.events"],
      clientIdField: "clientId",
      clientSecretField: "clientSecret",
      refreshTokenField: "refreshToken",
      extraAuthorizationParams: { prompt: "consent" },
    });
    // A literal public client id and a custom-scheme redirect, with no client
    // id field: the shape the browser login (`pontix login`) runs from.
    expect(byId.get("wallapop")?.oauth).toEqual({
      authorizationUrl: "https://accounts.wallapop.com/realms/wallapop-internal/protocol/openid-connect/auth",
      tokenUrl: "https://accounts.wallapop.com/realms/wallapop-internal/protocol/openid-connect/token",
      scopes: ["openid", "offline_access"],
      clientId: "ios",
      refreshTokenField: "refreshToken",
      redirectUri: "com.wallapop://callback",
      // authContext is a synthetic blob generated per process, so it is matched
      // by type, not value; the rest stays strict so a dropped field still fails.
      extraAuthorizationParams: { authContext: expect.any(String), ui_locales: "es-ES" },
    });
    // Absent, not null and not {}: a panel offering a sign-in button to a
    // connector that has no sign-in would be reading "{}" as "yes".
    expect(byId.get("mercadona")).not.toHaveProperty("oauth");
  });

  it("carries no credential value in the sign-in declaration", async () => {
    const secrets = {
      PONTIX_GCAL_CLIENT_ID: "client-id-value-9f2c",
      PONTIX_GCAL_CLIENT_SECRET: "client-secret-value-9f2c",
      PONTIX_GCAL_REFRESH_TOKEN: "refresh-token-value-9f2c",
    };
    const { stdout } = await run(process.execPath, ["dist/index.js", "inspect", "gcal"], {
      timeout: 30_000,
      env: { ...process.env, ...secrets },
    });

    // Field names and URLs only. The whole output is checked, not just `oauth`,
    // because the leak this guards against is any value reaching the boundary.
    for (const value of Object.values(secrets)) expect(stdout).not.toContain(value);
  });

  it("sees an adapter built in this repository and installed nowhere", async () => {
    // wallapop is built under `adapters/` and is not a dependency of the CLI.
    // Before the directory source existed it was invisible here, and the panel
    // could only report it as something to install.
    const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
    const modules = (JSON.parse(stdout) as { modules: { id: string; country?: string }[] }).modules;

    const wallapop = modules.find((module) => module.id === "wallapop");
    expect(wallapop?.country).toBe("ES");
  });

  it("reports only the sign-in origin and sign-in hosts of a browserAuth connector", async () => {
    const fixture = plantInstalledFixture(
      "inspect-browser-auth",
      `export default {
  id: "browser-auth-probe",
  displayName: "Browser auth probe",
  homepage: "https://www.example.test",
  sourceKind: "private_api",
  category: "other",
  browserOrigins: ["https://www.example.test", "https://api.example.test"],
  browserAuth: { origin: "https://www.example.test", storage: "localStorage", key: "store", jsonPath: "token", hosts: ["https://api.example.test"], signInOrigins: ["https://auth.example.test"] },
  credentials: { fields: [] },
  tools: [],
  createSession: async () => ({ healthcheck: async () => {}, close: async () => {} }),
};
`,
    );
    try {
      const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
      const modules = (JSON.parse(stdout) as { modules: { id: string; browserAuth?: unknown }[] }).modules;
      const byId = new Map(modules.map((m) => [m.id, m]));

      expect(byId.get("browser-auth-probe")?.browserAuth).toEqual({ origin: "https://www.example.test", signInOrigins: ["https://auth.example.test"] });
      expect(byId.get("mercadona")).not.toHaveProperty("browserAuth");
    } finally {
      fixture.remove();
    }
  });

  it("reports a declared human check, and nothing for a connector without one", async () => {
    const fixture = plantInstalledFixture(
      "inspect-human-check",
      `export default {
  id: "human-check-probe",
  displayName: "Human check probe",
  homepage: "https://www.example.test",
  sourceKind: "private_api",
  category: "other",
  browserOrigins: ["https://www.example.test"],
  humanCheck: { url: "https://www.example.test/challenge", cookie: "cf_clearance" },
  credentials: { fields: [] },
  tools: [],
  createSession: async () => ({ healthcheck: async () => {}, close: async () => {} }),
};
`,
    );
    try {
      const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
      const modules = (JSON.parse(stdout) as { modules: { id: string; humanCheck?: unknown }[] }).modules;
      const byId = new Map(modules.map((m) => [m.id, m]));

      expect(byId.get("human-check-probe")?.humanCheck).toEqual({
        url: "https://www.example.test/challenge",
        cookie: "cf_clearance",
      });
      expect(byId.get("mercadona")).not.toHaveProperty("humanCheck");
    } finally {
      fixture.remove();
    }
  });

  it("reports a server URL field's kind, and nothing for an ordinary field", async () => {
    const fixture = plantInstalledFixture(
      "inspect-server-url",
      `export default {
  id: "server-url-probe",
  displayName: "Server URL probe",
  homepage: "https://www.example.test",
  sourceKind: "private_api",
  category: "other",
  credentials: { fields: [
    { name: "serverUrl", env: "PONTIX_PROBE_SERVER_URL", description: "u", secret: false, required: true, kind: "serverUrl" },
    { name: "token", env: "PONTIX_PROBE_TOKEN", description: "t", secret: true, required: true },
  ] },
  tools: [],
  createSession: async () => ({ healthcheck: async () => {}, close: async () => {} }),
};
`,
    );
    try {
      const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
      const modules = (JSON.parse(stdout) as { modules: { id: string; credentials: { name: string; kind?: string }[] }[] }).modules;
      const fields = modules.find((m) => m.id === "server-url-probe")?.credentials ?? [];
      expect(fields.find((f) => f.name === "serverUrl")?.kind).toBe("serverUrl");
      expect(fields.find((f) => f.name === "token")).not.toHaveProperty("kind");
    } finally {
      fixture.remove();
    }
  });

  it("says where the CLI itself is installed, for installing connectors beside it", async () => {
    const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], { timeout: 30_000 });
    const cli = (JSON.parse(stdout) as { cli: { install: string; installRoot: string | null } }).cli;

    // Tests run from the workspace, which is a checkout.
    expect(cli).toEqual({ install: "checkout", installRoot: null });
  });

  it("keeps describing the others when one discovered module cannot be loaded", async () => {
    // The panel reads this command and never imports adapter code, so a reject
    // here left it with nothing to show: not the fault, not the connectors that
    // work. One broken install used to cost the whole catalogue.
    const broken = plantInstalledFixture("inspect-tolerated", BROKEN);
    try {
      const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], {
        timeout: 30_000,
      });
      const parsed = JSON.parse(stdout) as {
        modules: { id: string }[];
        unavailable?: { id: string; problem: string }[];
      };

      const listed = parsed.modules.map((module) => module.id);
      expect(listed).toContain("mercadona");
      // Not among the modules: every entry there carries credentials and tools,
      // and this one has neither.
      expect(listed).not.toContain(broken.id);
      expect(parsed.unavailable?.find((entry) => entry.id === broken.id)?.problem).toMatch(
        /this connector is broken/,
      );
    } finally {
      broken.remove();
    }

    // And with the fixture gone the key goes too — absent, not empty, so a
    // catalogue reading this output sees exactly what it saw before any of
    // this existed.
    //
    // This half asserts an absence across the whole installed scope, which is
    // shared: it holds because the only suites that plant fixtures are this
    // one and the registry's, tests within a file run in order, and
    // `fileParallelism` is off in vitest.config.ts so the two never overlap.
    // It lives here, after the removal, rather than in a test of its own that
    // would read like a pure contract check while quietly depending on all
    // three.
    const { stdout } = await run(process.execPath, ["dist/index.js", "inspect"], {
      timeout: 30_000,
    });
    expect(JSON.parse(stdout)).not.toHaveProperty("unavailable");
  });

  it("still fails when the module it was asked about cannot be loaded", async () => {
    // Naming a module is asking about that module. Answering with a shorter
    // list would be silence about the one thing that was asked.
    const broken = plantInstalledFixture("inspect-named", BROKEN);
    try {
      await expect(
        run(process.execPath, ["dist/index.js", "inspect", broken.id], { timeout: 30_000 }),
      ).rejects.toThrow(/this connector is broken/);
    } finally {
      broken.remove();
    }
  });
});
