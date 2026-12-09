import { defineAdapter, type Adapter } from "@pontix/core/adapter";
import { runTelegramLogin } from "./login.js";
import { mtcuteBackend } from "./mtcute.js";
import type { TelegramBackend } from "./port.js";
import { createTelegramSession, type TelegramSession } from "./session.js";
import { downloadMedia } from "./tools/download-media.js";
import { getMe } from "./tools/get-me.js";
import { listChats } from "./tools/list-chats.js";
import { listTopics } from "./tools/list-topics.js";
import { readMessages } from "./tools/read-messages.js";
import { searchMessages } from "./tools/search-messages.js";

export const ADAPTER_ID = "telegram";

/**
 * Telegram connector: your own account, through the user API (MTProto), read-only.
 *
 * Personal use only. Telegram's API Terms restrict how platform data may be
 * used, AI services included, and `pontix login telegram` makes the operator
 * accept that before anything is contacted. See the README.
 *
 * Each operator uses their own `api_id`. The connector declares
 * `exclusiveSession` because Telegram kills a session used from two
 * connections at once; pontix then keeps one live session per account.
 *
 * Built from a backend so tests inject a fake one; the default export uses the
 * real library.
 */
export function createTelegramAdapter(backend: TelegramBackend): Adapter<TelegramSession> {
  return defineAdapter<TelegramSession>({
    id: ADAPTER_ID,
    displayName: "Telegram",
    homepage: "https://core.telegram.org/api/terms",
    sourceKind: "official_api",
    category: "messaging",
    exclusiveSession: true,
    credentials: {
      fields: [
        {
          name: "apiId",
          env: "PONTIX_TELEGRAM_API_ID",
          description: "Your api_id from https://my.telegram.org (API development tools). A number, not a secret.",
          secret: false,
          required: true,
          // Connect asks for it, with the link, so the panel asks nowhere else.
          setBy: "login",
        },
        {
          name: "apiHash",
          env: "PONTIX_TELEGRAM_API_HASH",
          description: "Your api_hash from https://my.telegram.org (API development tools).",
          secret: true,
          required: true,
          setBy: "login",
        },
        {
          name: "session",
          env: "PONTIX_TELEGRAM_SESSION",
          description: "Session string for your account. Obtain it with `pontix login telegram`. Equivalent to full access to the account.",
          secret: true,
          required: true,
          // Only the login can produce it; the panel shows it as set or unset.
          setBy: "login",
        },
      ],
    },
    interactiveLogin: (io, current) => runTelegramLogin(io, current, backend),
    tools: [getMe, listChats, listTopics, readMessages, searchMessages, downloadMedia],
    createSession: (context) => createTelegramSession(context, backend),
  });
}

export default createTelegramAdapter(mtcuteBackend);
