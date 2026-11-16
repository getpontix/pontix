import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loginModule, type Sources } from "./modules.js";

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

  it("falls back to stderr, then to a generic message", async () => {
    expect(await loginModule("w", sources("echo boom >&2\nexit 1"))).toEqual({ ok: false, message: "boom" });
    expect(await loginModule("w", sources("exit 1"))).toEqual({
      ok: false,
      message: "The sign-in did not complete.",
    });
  });
});
