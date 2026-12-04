import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentialedViewUrl } from "./login-view-url.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-view-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("credentialedViewUrl", () => {
  it("puts the file's password and the user into the address, encoded", () => {
    const file = join(dir, "password");
    writeFileSync(file, "p@ss/w:rd#1");
    const warn = vi.fn();

    const url = new URL(credentialedViewUrl("http://localhost:3000/", file, "pontix", warn) ?? "");

    expect(url.username).toBe("pontix");
    expect(decodeURIComponent(url.password)).toBe("p@ss/w:rd#1");
    expect(url.host).toBe("localhost:3000");
    expect(warn).not.toHaveBeenCalled();
  });

  it("defaults the user to pontix and drops a trailing newline", () => {
    const file = join(dir, "password");
    writeFileSync(file, "abc\n");

    expect(credentialedViewUrl("http://localhost:3000/", file, undefined)).toBe("http://pontix:abc@localhost:3000/");
  });

  it("falls back to the plain address, without naming the value, when the file is missing", () => {
    const warn = vi.fn();

    expect(credentialedViewUrl("http://localhost:3000/", join(dir, "nope"), "pontix", warn)).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("falls back, with a warning, when the file is empty", () => {
    const file = join(dir, "password");
    writeFileSync(file, "\n");
    const warn = vi.fn();

    expect(credentialedViewUrl("http://localhost:3000/", file, "pontix", warn)).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("does nothing when no file is configured or there is no viewer", () => {
    const file = join(dir, "password");
    writeFileSync(file, "abc");
    const warn = vi.fn();

    expect(credentialedViewUrl("http://localhost:3000/", undefined, "pontix", warn)).toBeUndefined();
    expect(credentialedViewUrl(undefined, file, "pontix", warn)).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });
});
