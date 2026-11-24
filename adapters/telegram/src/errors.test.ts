import { PontixError } from "@pontix/core/adapter";
import { describe, expect, it } from "vitest";
import { mapTelegramError } from "./errors.js";
import { TelegramRpcError } from "./port.js";

describe("mapTelegramError", () => {
  it.each([
    "AUTH_KEY_UNREGISTERED",
    "SESSION_REVOKED",
    "AUTH_KEY_DUPLICATED",
    "USER_DEACTIVATED",
    "USER_DEACTIVATED_BAN",
  ])("%s is an auth failure that names the login command", (text) => {
    const mapped = mapTelegramError(new TelegramRpcError(text));
    expect(mapped.code).toBe("auth_failed");
    expect(mapped.message).toContain("pontix login telegram");
  });

  it("maps a flood wait to rate limited with the seconds", () => {
    const mapped = mapTelegramError(new TelegramRpcError("FLOOD_WAIT_42", 42));
    expect(mapped.code).toBe("rate_limited");
    expect(mapped.retryAfterMs).toBe(42_000);
    expect(mapped.message).toContain("42");
  });

  it("maps the library's normalized flood text, whose seconds travel apart", () => {
    const mapped = mapTelegramError(new TelegramRpcError("FLOOD_WAIT_%d", 42));
    expect(mapped.code).toBe("rate_limited");
    expect(mapped.retryAfterMs).toBe(42_000);
  });

  it("reads the seconds from the code when none is given", () => {
    expect(mapTelegramError(new TelegramRpcError("FLOOD_WAIT_7")).retryAfterMs).toBe(7_000);
  });

  it.each(["CHANNEL_PRIVATE", "PEER_ID_INVALID", "USERNAME_NOT_OCCUPIED", "USERNAME_INVALID"])(
    "%s is invalid input pointing at the chat list",
    (text) => {
      const mapped = mapTelegramError(new TelegramRpcError(text));
      expect(mapped.code).toBe("invalid_input");
      expect(mapped.message).toContain("telegram_list_chats");
    },
  );

  it("maps any other Telegram error to upstream unavailable, with its code only", () => {
    const mapped = mapTelegramError(new TelegramRpcError("INTERNAL_SERVER_ERROR"));
    expect(mapped.code).toBe("upstream_unavailable");
    expect(mapped.message).toContain("INTERNAL_SERVER_ERROR");
  });

  it("never copies an unknown error's message, which could carry content", () => {
    const mapped = mapTelegramError(new Error("secret message body: hunter2"));
    expect(mapped.code).toBe("upstream_unavailable");
    expect(mapped.message).not.toContain("hunter2");
  });

  it("passes a PontixError through unchanged", () => {
    const original = new PontixError("invalid_input", "x");
    expect(mapTelegramError(original)).toBe(original);
  });
});
