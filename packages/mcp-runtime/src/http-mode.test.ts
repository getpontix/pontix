import { describe, expect, it } from "vitest";
import { resolveHttpMode } from "./http-mode.js";

/**
 * The one non-negotiable about serving MCP over HTTP.
 *
 * Over stdio the parent process is the boundary: a client spawned conduit, so
 * it already has the operator's trust. Over HTTP there is no parent — anything
 * that can reach the port can call `mercadona_list_orders`, and that is
 * somebody's order history.
 */
describe("deciding whether an HTTP hub may listen", () => {
  const token = "0123456789abcdef0123456789abcdef";

  it("allows loopback with no token, where the operating system is the boundary", () => {
    for (const host of ["127.0.0.1", "localhost", "::1", "[::1]"]) {
      expect(resolveHttpMode({ host, port: 7800, token: undefined }), host).toEqual({
        host,
        port: 7800,
      });
    }
  });

  it("refuses a network address with no token", () => {
    // The failure this prevents: `--http --host 0.0.0.0` on a homelab, and the
    // hub answers anyone on the LAN with the contents of a supermarket account.
    for (const host of ["0.0.0.0", "192.168.1.40", "::", "conduit.lan"]) {
      expect(() => resolveHttpMode({ host, port: 7800, token: undefined }), host).toThrow(
        /Refusing to serve MCP over HTTP/,
      );
    }
  });

  it("serves a network address once there is a token", () => {
    expect(resolveHttpMode({ host: "0.0.0.0", port: 7800, token })).toEqual({
      host: "0.0.0.0",
      port: 7800,
      token,
    });
  });

  it("refuses a token short enough to guess", () => {
    // Rejected rather than warned about: a short token reads as protection,
    // which is worse than the honest absence of any.
    for (const short of ["hunter2", "conduit", "0123456789abcdef"]) {
      expect(() => resolveHttpMode({ host: "0.0.0.0", port: 7800, token: short }), short).toThrow(
        /at least 24 characters/,
      );
    }
  });

  it("treats whitespace as no token, so a blank variable is not protection", () => {
    // `CONDUIT_HTTP_TOKEN=" "` set by a broken script must refuse to bind, not
    // bind with a one-space secret.
    expect(() => resolveHttpMode({ host: "0.0.0.0", port: 7800, token: "   " })).toThrow(
      /Refusing to serve MCP over HTTP/,
    );
    expect(resolveHttpMode({ host: "127.0.0.1", port: 7800, token: "  " })).toEqual({
      host: "127.0.0.1",
      port: 7800,
    });
  });

  it("trims a token, because a copied one carries a newline", () => {
    expect(resolveHttpMode({ host: "0.0.0.0", port: 7800, token: `  ${token}\n` }).token).toBe(
      token,
    );
  });
});
