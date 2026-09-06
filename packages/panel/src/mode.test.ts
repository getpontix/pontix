import { describe, expect, it } from "vitest";
import { resolveAuthMode } from "./mode.js";

/**
 * The panel's one non-negotiable: it may be served with no front door, but only
 * where nothing but this machine can reach it.
 */
describe("deciding whether the panel gets a front door", () => {
  it("serves open on loopback, which is what makes a rebuild loop bearable", () => {
    for (const host of ["127.0.0.1", "localhost", "::1", "[::1]"]) {
      expect(resolveAuthMode({ host, noAuth: true, passphrase: undefined })).toEqual({
        openAccess: true,
      });
    }
  });

  it("refuses to serve open on an address a network can reach", () => {
    // The failure this prevents: a switch added for local work becomes the
    // homelab configuration, and the panel that decides which connectors run
    // answers to anyone on the LAN.
    for (const host of ["0.0.0.0", "192.168.1.40", "::"]) {
      expect(() => resolveAuthMode({ host, noAuth: true, passphrase: "a-long-passphrase" })).toThrow(
        /only works bound to loopback/,
      );
    }
  });

  it("refuses to start with no passphrase and no explicit open switch", () => {
    // Silence must not default to open. A missing passphrase is a mistake, and
    // guessing that it means "no auth wanted" is how panels end up exposed.
    for (const passphrase of [undefined, "", "   "]) {
      expect(() => resolveAuthMode({ host: "0.0.0.0", noAuth: false, passphrase })).toThrow(
        /CONDUIT_PANEL_PASSPHRASE/,
      );
    }
  });

  it("hands back the passphrase trimmed, so the front door matches what was pasted", () => {
    expect(resolveAuthMode({ host: "127.0.0.1", noAuth: false, passphrase: "  a-long-passphrase\n" })).toEqual(
      { openAccess: false, passphrase: "a-long-passphrase" },
    );
  });
});
