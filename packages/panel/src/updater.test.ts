import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Updater, type PlannedInstall } from "./updater.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-updater-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function root(name: string, files: string[] = []): string {
  const path = join(dir, name);
  mkdirSync(join(path, "node_modules"), { recursive: true });
  for (const file of files) writeFileSync(join(path, file), "");
  return path;
}

function updater(run: () => Promise<{ stdout: string; stderr: string }>): Updater {
  return new Updater({ checker: null, container: false, run: run as never });
}

function ready(planned: PlannedInstall): Extract<PlannedInstall, { ok: true }> {
  if (!planned.ok) throw new Error(`refused: ${planned.error}`);
  return planned;
}

describe("one package manager per install root", () => {
  async function held() {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    let started = 0;
    const subject = updater(async () => {
      started += 1;
      await gate;
      return { stdout: "", stderr: "" };
    });
    return { subject, release, started: () => started };
  }

  it("refuses an install of another connector while one runs in the same root", async () => {
    const app = root("app", ["pnpm-lock.yaml"]);
    const { subject, release, started } = await held();
    const cli = { install: "npm", installRoot: app } as const;
    const a = ready(await subject.planInstall({ package: "@pontix/adapter-a", version: "1.0.0" }, cli));
    const b = ready(await subject.planInstall({ package: "@pontix/adapter-b", version: "1.0.0" }, cli));

    const first = subject.applyInstall("a", a);
    const second = await subject.applyInstall("b", b);
    expect(second).toMatchObject({ ok: false, status: 409, error: "install_in_progress" });
    expect(started()).toBe(1);
    release();
    expect((await first).ok).toBe(true);
    // The lock is released: the same install can now go.
    expect((await subject.applyInstall("b", b)).ok).toBe(true);
  });

  it("refuses an update while an install runs in the same root, and the reverse", async () => {
    const app = root("app", ["pnpm-lock.yaml"]);
    const { subject, release } = await held();
    const cli = { install: "npm", installRoot: app } as const;
    const install = ready(await subject.planInstall({ package: "@pontix/adapter-a", version: "1.0.0" }, cli));
    const update = {
      ok: true as const,
      from: "1.0.0",
      to: "1.1.0",
      plan: { file: "pnpm", args: ["add", "@pontix/adapter-b@1.1.0"], cwd: app, display: "pnpm add @pontix/adapter-b@1.1.0" },
    };

    const running = subject.applyInstall("a", install);
    expect(await subject.apply("b", update)).toMatchObject({ ok: false, status: 409, error: "update_in_progress" });
    release();
    await running;
  });

  it("lets two different roots run side by side", async () => {
    const { subject, release, started } = await held();
    const one = ready(
      await subject.planInstall({ package: "@pontix/adapter-a", version: "1.0.0" }, { install: "npm", installRoot: root("one", ["pnpm-lock.yaml"]) }),
    );
    const two = ready(
      await subject.planInstall({ package: "@pontix/adapter-b", version: "1.0.0" }, { install: "npm", installRoot: root("two", ["pnpm-lock.yaml"]) }),
    );
    const first = subject.applyInstall("a", one);
    const second = subject.applyInstall("b", two);
    await new Promise((done) => setTimeout(done, 20));
    expect(started()).toBe(2);
    release();
    expect((await first).ok && (await second).ok).toBe(true);
  });
});

describe("planInstall refusals", () => {
  const subject = updater(async () => ({ stdout: "", stderr: "" }));

  it("reports a version that is not semver under its own code", async () => {
    const planned = await subject.planInstall(
      { package: "@pontix/adapter-a", version: "latest" },
      { install: "npm", installRoot: root("app", ["pnpm-lock.yaml"]) },
    );
    expect(planned).toMatchObject({ ok: false, error: "invalid_version" });
  });

  it("keeps no_package for a name outside the official scope", async () => {
    const planned = await subject.planInstall(
      { package: "left-pad", version: "1.0.0" },
      { install: "npm", installRoot: root("app") },
    );
    expect(planned).toMatchObject({ ok: false, error: "no_package" });
  });

  it("carries the command it names in its message, for every manual outcome", async () => {
    const target = "@pontix/adapter-a@1.0.0";
    const connector = { package: "@pontix/adapter-a", version: "1.0.0" };
    const cases: [PlannedInstall, string][] = [
      [await subject.planInstall(connector, undefined), `npm install ${target}`],
      [await subject.planInstall(connector, { install: "checkout" }), `pnpm add ${target}`],
      [await subject.planInstall(connector, { install: "npm", installRoot: root("yarn", ["yarn.lock"]) }), `yarn add ${target}`],
    ];
    for (const [planned, command] of cases) {
      expect(planned).toMatchObject({ ok: false, command });
      if (!planned.ok) expect(planned.message).toContain(command);
    }
  });

  it("inspects a root once for a whole batch", async () => {
    let asked = 0;
    const counting = updater(async () => {
      asked += 1;
      throw new Error("npm is not here");
    });
    const batch = ["a", "b", "c"].map((id) => ({ package: `@pontix/adapter-${id}`, version: "1.0.0" }));
    const planned = await counting.planInstalls(batch, { install: "npm", installRoot: root("bare") });
    expect(planned).toHaveLength(3);
    expect(asked).toBe(1);
  });
});
