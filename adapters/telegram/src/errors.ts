import { PontixError } from "@pontix/core/adapter";
import { TelegramRpcError } from "./port.js";

const ADAPTER_ID = "telegram";

/** Codes that mean the stored session is no longer valid: only a new login fixes them. */
const SESSION_DEAD = new Set([
  "AUTH_KEY_UNREGISTERED",
  "AUTH_KEY_INVALID",
  "AUTH_KEY_DUPLICATED",
  "SESSION_REVOKED",
  "SESSION_EXPIRED",
  "USER_DEACTIVATED",
  "USER_DEACTIVATED_BAN",
]);

/** Codes that mean the request named a chat that does not exist or cannot be read. */
const BAD_CHAT = new Set(["CHANNEL_PRIVATE", "PEER_ID_INVALID", "USERNAME_NOT_OCCUPIED", "USERNAME_INVALID", "CHAT_ID_INVALID"]);

const FLOOD_WAIT = /^FLOOD_WAIT_(\d+)$/;

/**
 * Turns whatever the port threw into the error taxonomy every adapter shares.
 *
 * Only Telegram's own error code is ever put in a message: never the request,
 * never message content, never the session.
 */
export function mapTelegramError(error: unknown): PontixError {
  if (error instanceof PontixError) return error;

  if (error instanceof TelegramRpcError) {
    const text = error.text;
    if (SESSION_DEAD.has(text)) {
      return new PontixError(
        "auth_failed",
        `Telegram no longer accepts this session (${text}). Run \`pontix login telegram\` to sign in again.`,
        { adapterId: ADAPTER_ID, cause: error },
      );
    }
    const flood = FLOOD_WAIT.exec(text);
    const seconds = error.seconds ?? (flood?.[1] === undefined ? undefined : Number(flood[1]));
    if (flood !== null || seconds !== undefined) {
      const wait = seconds ?? 0;
      return new PontixError("rate_limited", `Telegram asks to wait ${wait} seconds before the next request (${text}).`, {
        adapterId: ADAPTER_ID,
        retryAfterMs: wait * 1000,
        cause: error,
      });
    }
    if (BAD_CHAT.has(text)) {
      return new PontixError(
        "invalid_input",
        `Telegram cannot open that chat (${text}). Use an id from telegram_list_chats, or a public @username you can read.`,
        { adapterId: ADAPTER_ID, cause: error },
      );
    }
    return new PontixError("upstream_unavailable", `Telegram answered with an error (${text}).`, {
      adapterId: ADAPTER_ID,
      cause: error,
    });
  }

  // Anything else (a dropped connection, a library fault): the class name only,
  // because the message of an arbitrary error may carry request content.
  const kind = error instanceof Error ? error.name : "unknown error";
  return new PontixError("upstream_unavailable", `Could not reach Telegram (${kind}).`, {
    adapterId: ADAPTER_ID,
    cause: error,
  });
}
