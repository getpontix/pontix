import type {
  ChatDto,
  ChatKind,
  ConnectOptions,
  HistoryOptions,
  MessageDto,
  PersonDto,
  QrLoginOptions,
  SearchOptions,
  TelegramBackend,
  TelegramPort,
} from "./port.js";
import { TelegramRpcError } from "./port.js";

/**
 * The only file that imports the protocol library, and the only place its
 * classes exist. Everything leaves here as the plain types in `port.ts`.
 *
 * Two rules hold for every client built here:
 * - `MemoryStorage`, always. The default storage is a SQLite file in the
 *   working directory; the session must live only in pontix's credential store.
 * - Nothing here marks a message as read: `readHistory` is never called.
 *
 * Loaded on first use, so starting `pontix serve` for other connectors does not
 * pay for the library.
 */
type Mt = typeof import("@mtcute/node");
type Client = InstanceType<Mt["TelegramClient"]>;
type MtMessage = Awaited<ReturnType<Client["getHistory"]>>[number];
type MtPeer = MtMessage["chat"];

/**
 * How this client names itself in the account's list of active sessions
 * (Settings > Devices). Without it the library announces itself, which tells
 * the account owner nothing about what holds the session.
 */
const DEVICE = { deviceModel: "Pontix", systemVersion: "MCP connector", appVersion: "Pontix" } as const;

async function load(): Promise<Mt> {
  return import("@mtcute/node");
}

/** Turns the library's RPC error into ours; anything else passes through. */
export function wrap(mt: Mt, error: unknown): unknown {
  if (mt.tl.RpcError.is(error)) {
    // mtcute normalizes a parameterized text ("FLOOD_WAIT_%d") and carries the
    // number in `seconds`; the literal form is kept as a fallback.
    // Only waits: a *_MIGRATE_%d carries a DC id (in `newDc`), never a delay.
    const seconds = (error as { seconds?: unknown }).seconds;
    if (/_WAIT_%d$/.test(error.text) && typeof seconds === "number") {
      return new TelegramRpcError(error.text, seconds);
    }
    const flood = /^FLOOD_WAIT_(\d+)$/.exec(error.text);
    return new TelegramRpcError(error.text, flood?.[1] === undefined ? undefined : Number(flood[1]));
  }
  return error;
}

function person(peer: MtPeer): PersonDto {
  return { id: peer.id, name: peer.displayName, username: peer.username };
}

function kindOf(peer: MtPeer): ChatKind {
  if (peer.type === "user") return peer.isBot ? "bot" : "private";
  switch (peer.chatType) {
    case "channel":
      return "channel";
    case "supergroup":
    case "gigagroup":
      return "supergroup";
    default:
      return "group";
  }
}

function mediaOf(message: MtMessage): string | null {
  return message.media?.type ?? null;
}

function message(m: MtMessage): MessageDto {
  let sender: PersonDto | null = null;
  try {
    sender = person(m.sender);
  } catch {
    sender = null;
  }
  return {
    id: m.id,
    date: m.date,
    text: m.text,
    sender,
    mediaType: mediaOf(m),
    replyToId: m.replyToMessage?.id ?? null,
    forwarded: m.forward !== null,
    outgoing: m.isOutgoing,
    chat: { id: m.chat.id, title: m.chat.displayName },
  };
}

/** A marked id stays a number; a username loses its `@`. */
function chatRef(chat: string): number | string {
  return /^-?\d+$/.test(chat) ? Number(chat) : chat.replace(/^@/, "");
}

function port(mt: Mt, tg: Client, initialSession: string): TelegramPort {
  const guard = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      throw wrap(mt, error);
    }
  };
  return {
    me: () =>
      guard(async () => {
        const me = await tg.getMe();
        return person(me);
      }),
    listChats: ({ limit, includeArchived }) =>
      guard(async () => {
        const chats: ChatDto[] = [];
        for await (const dialog of tg.iterDialogs({ limit, archived: includeArchived ? "keep" : "exclude" })) {
          const last = dialog.lastMessage;
          chats.push({
            id: dialog.peer.id,
            title: dialog.peer.displayName,
            kind: kindOf(dialog.peer),
            username: dialog.peer.username,
            unreadCount: dialog.unreadCount,
            isPinned: dialog.isPinned,
            lastMessage:
              last === null ? null : { id: last.id, date: last.date, text: last.text, mediaType: mediaOf(last) },
          });
        }
        return chats;
      }),
    history: (chat: string, { limit, beforeId, since }: HistoryOptions) =>
      guard(async () => {
        const out: MessageDto[] = [];
        // Newest first, so the first message older than `since` ends the walk.
        // The limit bounds the walk either way.
        const iterator = tg.iterHistory(chatRef(chat), {
          limit,
          ...(beforeId === undefined ? {} : { offset: { id: beforeId, date: 0 } }),
        });
        for await (const m of iterator) {
          if (since !== undefined && m.date < since) break;
          if (!m.isService) out.push(message(m));
        }
        return out;
      }),
    search: ({ query, chat, limit, since, until }: SearchOptions) =>
      guard(async () => {
        const range = {
          ...(since === undefined ? {} : { minDate: since }),
          ...(until === undefined ? {} : { maxDate: until }),
        };
        const found =
          chat === undefined
            ? await tg.searchGlobal({ query, limit, ...range })
            : await tg.searchMessages({ chatId: chatRef(chat), query, limit, ...range });
        return found.filter((m) => !m.isService).map(message);
      }),
    // Falls back to the string we started with when the library has nothing newer.
    exportSession: () => guard(async () => (await tg.exportSession()) || initialSession),
    close: () => tg.destroy(),
  };
}

export const mtcuteBackend: TelegramBackend = {
  async connect({ apiId, apiHash, session }: ConnectOptions): Promise<TelegramPort> {
    const mt = await load();
    // No updates: this client only answers requests, and a live update loop is
    // a second reason for Telegram to see the account as busy.
    const tg = new mt.TelegramClient({
      apiId,
      apiHash,
      storage: new mt.MemoryStorage(),
      disableUpdates: true,
      initConnectionOptions: DEVICE,
    });
    try {
      await tg.importSession(session);
      return port(mt, tg, session);
    } catch (error) {
      await tg.destroy().catch(() => undefined);
      throw wrap(mt, error);
    }
  },

  async loginByQr({ apiId, apiHash, onUrl, password, onInvalidPassword, signal }: QrLoginOptions): Promise<string> {
    const mt = await load();
    // Updates stay ON here: the QR login completes when Telegram pushes
    // `updateLoginToken`, which a client with updates disabled never sees.
    const tg = new mt.TelegramClient({ apiId, apiHash, storage: new mt.MemoryStorage(), initConnectionOptions: DEVICE });
    try {
      await tg.signInQr({
        onUrlUpdated: (url) => onUrl(url),
        password,
        invalidPasswordCallback: onInvalidPassword,
        abortSignal: signal,
      });
      return await tg.exportSession();
    } catch (error) {
      throw wrap(mt, error);
    } finally {
      await tg.destroy().catch(() => undefined);
    }
  },
};
