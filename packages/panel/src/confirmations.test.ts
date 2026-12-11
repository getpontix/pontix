import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { interpretCapture, needsConfirmation, readConfirmations, recordConfirmation } from "./confirmations.js";
import { confirmFieldNames, type Sources } from "./modules.js";
import { createPanel } from "./server.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-confirm-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const report = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    module: "shop",
    login: { ok: true },
    tools: [
      { name: "shop_orders", ok: true },
      { name: "shop_profile", ok: true },
    ],
    fields: [],
    ...over,
  });

describe("needsConfirmation", () => {
  it("is true only for an undocumented source nobody has verified", () => {
    expect(needsConfirmation({ sourceKind: "private_api" })).toBe(true);
    expect(needsConfirmation({ sourceKind: "browser_automation" })).toBe(true);
    expect(needsConfirmation({ sourceKind: "official_api" })).toBe(false);
    expect(needsConfirmation({ sourceKind: "authorized_export" })).toBe(false);
    expect(needsConfirmation({ sourceKind: "private_api", verifiedAt: "2026-09-08" })).toBe(false);
  });
});

describe("interpretCapture", () => {
  it("confirms when the login and every tool answered", () => {
    expect(interpretCapture(report(), "default", "2026-11-26")).toEqual({
      at: "2026-11-26",
      account: "default",
      ok: true,
    });
  });

  it("names the tool and the problem when one did not", () => {
    const found = interpretCapture(
      report({ tools: [{ name: "shop_orders", ok: false, problem: "no field matched" }, { name: "shop_profile", ok: true }] }),
      "maria",
      "2026-11-26",
    );

    expect(found).toEqual({
      at: "2026-11-26",
      account: "maria",
      ok: false,
      failed: [{ tool: "shop_orders", problem: "no field matched" }],
    });
  });

  it("names the login when it is the login that did not read", () => {
    const found = interpretCapture(report({ login: { ok: false, problem: "upstream changed shape" } }), "default");

    expect(found?.failed).toEqual([{ tool: "login", problem: "upstream changed shape" }]);
  });

  it("proves nothing when every tool came back empty, or when the answer is unreadable", () => {
    const allEmpty = report({ tools: [{ name: "a", ok: true, empty: true }, { name: "b", ok: true, empty: true }] });

    expect(interpretCapture(allEmpty, "default")).toBeUndefined();
    expect(interpretCapture("not json", "default")).toBeUndefined();
  });

  it("records nothing when every failure proves nothing about the fields", () => {
    const noEvidence = report({
      login: { ok: false, problem: "503", code: "upstream_unavailable" },
      tools: [{ name: "a", ok: false, problem: "slow down", code: "rate_limited" }],
    });
    const expired = report({
      tools: [{ name: "a", ok: false, problem: "session expired", code: "auth_required" }, { name: "b", ok: true }],
    });

    expect(interpretCapture(noEvidence, "default")).toBeUndefined();
    expect(interpretCapture(expired, "default")).toBeUndefined();
  });

  it("records a failure about the field names, with or without a code", () => {
    const coded = report({ tools: [{ name: "a", ok: false, problem: "shape", code: "upstream_changed" }] });
    const plain = report({ tools: [{ name: "a", ok: false, problem: "schema said no" }] });

    expect(interpretCapture(coded, "default", "2026-11-26")?.failed).toEqual([{ tool: "a", problem: "shape" }]);
    expect(interpretCapture(plain, "default", "2026-11-26")?.failed).toEqual([{ tool: "a", problem: "schema said no" }]);
  });

  it("lists only the real failures when no-evidence ones mix in", () => {
    const mixed = report({
      tools: [
        { name: "a", ok: false, problem: "shape", code: "upstream_changed" },
        { name: "b", ok: false, problem: "slow down", code: "rate_limited" },
      ],
    });

    expect(interpretCapture(mixed, "default", "2026-11-26")).toEqual({
      at: "2026-11-26",
      account: "default",
      ok: false,
      failed: [{ tool: "a", problem: "shape" }],
    });
  });

  it("counts a mix of empty and answered tools as confirmed", () => {
    const mixed = report({ tools: [{ name: "a", ok: true, empty: true }, { name: "b", ok: true }] });

    expect(interpretCapture(mixed, "default")?.ok).toBe(true);
  });
});

describe("the confirmations file", () => {
  it("round-trips, keeps other modules, and ignores what is not an entry", () => {
    const path = join(dir, "confirmations.json");
    recordConfirmation(path, "shop", { at: "2026-11-26", account: "default", ok: true });
    recordConfirmation(path, "gym", { at: "2026-11-25", account: "default", ok: false, failed: [{ tool: "gym_list", problem: "x" }] });

    expect(Object.keys(readConfirmations(path)).sort()).toEqual(["gym", "shop"]);

    writeFileSync(path, JSON.stringify({ shop: { at: "yesterday", account: "x", ok: true }, "../bad": {} }));
    expect(readConfirmations(path)).toEqual({});
    writeFileSync(path, "{ broken");
    expect(readConfirmations(path)).toEqual({});
  });
});

function stubCli(capture: string, seen: string): string {
  const cli = join(dir, "fake-pontix");
  writeFileSync(
    cli,
    `#!/bin/sh
echo "$*" >> "${seen}"
if [ "$1" = "capture" ]; then
  cat <<'JSON'
${capture}
JSON
  exit 0
fi
`,
  );
  chmodSync(cli, 0o755);
  return cli;
}

describe("confirmFieldNames", () => {
  it("runs a read-only capture with the check's credential flags and records the outcome", async () => {
    const seen = join(dir, "argv");
    const sources: Sources = {
      cli: stubCli(report(), seen),
      envFile: join(dir, "pontix.env"),
      statusFile: join(dir, "status.json"),
      iconDir: join(dir, "icons"),
      confirmationsFile: join(dir, "confirmations.json"),
    };

    const found = await confirmFieldNames("shop", sources, "maria");

    expect(found?.ok).toBe(true);
    const argv = readFileSync(seen, "utf8").trim();
    expect(argv).toBe(`capture shop --env-file ${sources.envFile} --account maria --json`);
    expect(argv).not.toContain("--write");
    expect(readConfirmations(join(dir, "confirmations.json"))["shop"]).toMatchObject({ account: "maria", ok: true });
  });

  it("records nothing when no confirmations file is configured", async () => {
    const seen = join(dir, "argv");
    const sources: Sources = {
      cli: stubCli(report(), seen),
      envFile: join(dir, "pontix.env"),
      statusFile: join(dir, "status.json"),
      iconDir: join(dir, "icons"),
    };

    expect(await confirmFieldNames("shop", sources)).toBeUndefined();
    expect(() => readFileSync(seen)).toThrow();
  });
});

describe("a passing check on the panel", () => {
  const modules = (sourceKind: string): string =>
    JSON.stringify({
      modules: [
        {
          id: "shop",
          displayName: "Shop",
          homepage: "https://shop.example",
          sourceKind,
          category: "other",
          credentials: [{ name: "email", env: "PONTIX_SHOP_EMAIL", required: true, secret: false, description: "" }],
          tools: [],
        },
      ],
    });

  /** `held` makes the capture wait until the returned `release` is called, so a test can look at it mid-run. */
  async function panel(
    sourceKind: string,
    captureOutput = report(),
    held = false,
  ): Promise<{ base: string; seen: string; release: () => void; idle: () => Promise<void>; stop: () => Promise<void> }> {
    const gate = join(dir, "gate");
    const seen = join(dir, "argv");
    const cli = join(dir, "fake-pontix");
    writeFileSync(
      cli,
      `#!/bin/sh
echo "$1" >> "${seen}"
case "$1" in
  inspect) cat <<'JSON'
${modules(sourceKind)}
JSON
  ;;
  check) echo '{"module":"shop","ok":true}' ;;
  capture) ${held ? `while [ ! -f "${gate}" ]; do sleep 0.05; done` : ":"}
  cat <<'JSON'
${captureOutput}
JSON
  ;;
esac
`,
    );
    chmodSync(cli, 0o755);
    writeFileSync(join(dir, "pontix.env"), "PONTIX_SHOP_EMAIL=me@example.test\n");
    const { server, listen, confirmationsIdle } = createPanel({
      configPath: join(dir, "panel.json"),
      openAccess: true,
      sources: {
        cli,
        envFile: join(dir, "pontix.env"),
        statusFile: join(dir, "status.json"),
        iconDir: join(dir, "icons"),
        confirmationsFile: join(dir, "confirmations.json"),
      },
      port: 0,
    });
    const address = await listen();
    return {
      base: `http://127.0.0.1:${address.port}`,
      seen,
      release: () => writeFileSync(gate, ""),
      idle: confirmationsIdle,
      // Waits for a capture still running, so no child outlives the test.
      stop: async () => {
        writeFileSync(gate, "");
        await confirmationsIdle();
        await new Promise<void>((done) => server.close(() => done()));
      },
    };
  }

  type Listed = { modules: { id: string; confirming?: boolean; confirmation?: { ok: boolean } }[] };
  const post = async (base: string): Promise<{ ok: boolean; confirming?: boolean; confirmation?: unknown }> =>
    (await (await fetch(`${base}/api/modules/shop/check`, { method: "POST" })).json()) as never;
  const list = async (base: string): Promise<Listed["modules"][number] | undefined> =>
    ((await (await fetch(`${base}/api/modules`)).json()) as Listed).modules.find((module) => module.id === "shop");

  it("answers at once, says it is confirming, and lists the outcome when the run ends", async () => {
    const { base, release, idle, stop } = await panel("private_api", report(), true);
    try {
      const answer = await post(base);

      // The capture is still held: the answer did not wait for it.
      expect(answer).toMatchObject({ ok: true, confirming: true });
      expect(answer.confirmation).toBeUndefined();
      expect(await list(base)).toMatchObject({ confirming: true });
      expect((await list(base))?.confirmation).toBeUndefined();

      release();
      await idle();

      const done = await list(base);
      expect(done?.confirmation?.ok).toBe(true);
      expect(done?.confirming).toBeUndefined();
    } finally {
      await stop();
    }
  });

  it("starts one capture per module and account, however often it is asked", async () => {
    const { base, seen, release, idle, stop } = await panel("private_api", report(), true);
    try {
      await post(base);
      await post(base);
      expect((await post(base)).confirming).toBe(true);
      release();
      await idle();

      expect(readFileSync(seen, "utf8").split("\n").filter((line) => line === "capture")).toHaveLength(1);
    } finally {
      await stop();
    }
  });

  it("does not capture for a source that publishes its schema", async () => {
    const { base, seen, stop } = await panel("official_api");
    try {
      const answer = (await (await fetch(`${base}/api/modules/shop/check`, { method: "POST" })).json()) as {
        confirmation?: unknown;
      };

      expect(answer.confirmation).toBeUndefined();
      expect(readFileSync(seen, "utf8")).not.toContain("capture");
    } finally {
      await stop();
    }
  });

  it("reports which tool failed to confirm", async () => {
    const failing = await panel("private_api", report({ tools: [{ name: "shop_orders", ok: false, problem: "no field matched" }] }));
    try {
      await post(failing.base);
      await failing.idle();

      const found = await list(failing.base);
      expect(found?.confirmation?.ok).toBe(false);
      expect((found?.confirmation as { failed?: { tool: string }[] } | undefined)?.failed?.[0]?.tool).toBe("shop_orders");
    } finally {
      await failing.stop();
    }
  });

  it("leaves the stored answer alone when the capture only hit a failure that proves nothing", async () => {
    const flaky = await panel(
      "private_api",
      report({ tools: [{ name: "shop_orders", ok: false, problem: "503", code: "upstream_unavailable" }] }),
    );
    try {
      await post(flaky.base);
      await flaky.idle();

      expect((await list(flaky.base))?.confirmation).toBeUndefined();
    } finally {
      await flaky.stop();
    }
  });
});
