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

  it("leaves the front door to the owner account when there is no passphrase, never open", () => {
    // Silence still must not default to open: no passphrase now means a first
    // run, where the page offers setup and everything else answers 401. The mode
    // carries no passphrase, which is how the caller knows to use the account.
    for (const passphrase of [undefined, "", "   "]) {
      expect(resolveAuthMode({ host: "0.0.0.0", noAuth: false, passphrase })).toEqual({ openAccess: false });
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
 * The cookie switch used to have no default, which stopped a first run before
 * any screen. The default now follows what the operator said about the address,
 * and says so when it has to guess.
 */
describe("deciding whether the session cookie is Secure", () => {
  it("takes an explicit true or false, trimmed, whatever the public URL says", () => {
    expect(resolveSecureCookies("true")).toEqual({ secure: true });
    expect(resolveSecureCookies(" false\n")).toEqual({ secure: false });
    expect(resolveSecureCookies("true", "http://localhost:7801")).toEqual({ secure: true });
    expect(resolveSecureCookies("false", "https://pontix.example.com")).toEqual({ secure: false });
  });

  it("follows the public URL when unset: https is Secure, http is not, and neither needs a notice", () => {
    for (const raw of [undefined, "", "   "]) {
      expect(resolveSecureCookies(raw, "https://pontix.example.com")).toEqual({ secure: true });
      expect(resolveSecureCookies(raw, "http://127.0.0.1:7801")).toEqual({ secure: false });
    }
  });

  it("with no public URL uses false and says why and how to change it", () => {
    // Secure over plain http would make sign-in fail with no explanation, so
    // the safe guess for a first run is false, said out loud.
    const result = resolveSecureCookies(undefined);
    expect(result.secure).toBe(false);
    expect(result.notice).toMatch(/not marked Secure/);
    expect(result.notice).toMatch(/PONTIX_PANEL_PUBLIC_URL/);
    expect(result.notice).toMatch(/PONTIX_PANEL_SECURE_COOKIES=true/);
  });

  it("still refuses a value it does not recognise rather than reading it as false", () => {
    for (const raw of ["1", "yes", "TRUE", "True", "on"]) {
      expect(() => resolveSecureCookies(raw, "https://pontix.example.com")).toThrow(/not a recognised value/);
    }
  });
});
