import { describe, expect, it } from "vitest";
import { resolveAuthMode, resolveSecureCookies } from "./mode.js";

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
        /PONTIX_PANEL_PASSPHRASE/,
      );
    }
  });

  it("hands back the passphrase trimmed, so the front door matches what was pasted", () => {
    expect(resolveAuthMode({ host: "127.0.0.1", noAuth: false, passphrase: "  a-long-passphrase\n" })).toEqual(
      { openAccess: false, passphrase: "a-long-passphrase" },
    );
  });
});

describe("a panel that can write credentials", () => {
  const token = "0123456789abcdef0123456789abcdef";

  it("refuses to serve open, even on loopback", () => {
    // Serving with no front door was acceptable because the panel held nothing
    // worth taking. That argument does not survive the panel being able to
    // write somebody's supermarket password, and loopback is not a defence:
    // anything running on this machine can reach it.
    expect(() =>
      resolveAuthMode({
        host: "127.0.0.1",
        noAuth: true,
        passphrase: undefined,
        canWriteCredentials: true,
      }),
    ).toThrow(/cannot be used together with PONTIX_SECRET_KEY/);
  });

  it("serves with a passphrase, as any panel does", () => {
    expect(
      resolveAuthMode({
        host: "0.0.0.0",
        noAuth: false,
        passphrase: token,
        canWriteCredentials: true,
      }),
    ).toEqual({ openAccess: false, passphrase: token });
  });

  it("leaves the open-on-loopback case alone when it cannot write any", () => {
    // The rebuild-loop convenience still exists for a panel that only decides
    // which connectors run.
    expect(
      resolveAuthMode({ host: "127.0.0.1", noAuth: true, passphrase: undefined }),
    ).toEqual({ openAccess: true });
  });
});

/**
 * The cookie switch has no default. A default of `false` would silently choose
 * the insecure option for an operator whose proxy deployment still exports a
 * stale variable name.
 */
describe("deciding whether the session cookie is Secure", () => {
  it("takes an explicit true or false, trimmed", () => {
    expect(resolveSecureCookies("true")).toBe(true);
    expect(resolveSecureCookies(" false\n")).toBe(false);
  });

  it("refuses to start when the switch is unset, instead of choosing the insecure option", () => {
    // The failure this prevents: PONTIX_PANEL_SECURE_COOKIES unset because the
    // operator still exports the old name, and a cookie with no Secure
    // attribute behind a TLS proxy.
    for (const raw of [undefined, "", "   "]) {
      expect(() => resolveSecureCookies(raw)).toThrow(/PONTIX_PANEL_SECURE_COOKIES.*not set/);
    }
  });

  it("refuses a value it does not recognise rather than reading it as false", () => {
    for (const raw of ["1", "yes", "TRUE", "True", "on"]) {
      expect(() => resolveSecureCookies(raw)).toThrow(/not a recognised value/);
    }
  });
});
