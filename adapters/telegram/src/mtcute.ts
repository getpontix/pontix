import { PontixError } from "@pontix/core/adapter";
import type {
  ChatDto,
  ChatKind,
  ConnectOptions,
  HistoryOptions,
  MediaDownload,
  MessageDto,
  PersonDto,
  QrLoginOptions,
  SearchOptions,
  TelegramBackend,
  TelegramPort,
  TopicDto,
} from "./port.js";
import { TelegramRpcError } from "./port.js";

/**
 * The only file that imports the protocol library (through `node-runtime.ts`), and the only place its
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
type Mt = typeof import("./node-runtime.js");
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
  return import("./node-runtime.js");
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

function isForum(peer: MtPeer): boolean {
  return peer.type === "chat" && peer.isForum;
}

/**
 * The topic a message belongs to. Telegram puts a topic message's topic id in its
 * reply header; a message in a forum without one is in the General topic (id 1).
 * Outside a forum there is none.
 */
function topicOf(m: MtMessage): number | null {
  if (m.isTopicMessage) return m.replyToMessage?.threadId ?? null;
  return isForum(m.chat) ? GENERAL_TOPIC : null;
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
    topicId: topicOf(m),
    forwarded: m.forward !== null,
    outgoing: m.isOutgoing,
    chat: { id: m.chat.id, title: m.chat.displayName },
  };
}

/** Telegram's id for the General topic of a forum. */
const GENERAL_TOPIC = 1;

function topic(t: Awaited<ReturnType<Client["getForumTopics"]>>[number]): TopicDto {
  let lastMessageDate: Date | null = null;
  try {
    lastMessageDate = t.lastMessage.date;
  } catch {
    // The library throws when the reply carried no last message for this topic.
    lastMessageDate = null;
  }
  return { id: t.id, title: t.title, closed: t.isClosed, pinned: t.isPinned, lastMessageDate };
}

/** The attachment kinds that are a file Telegram can serve; a poll, a contact or a location is not. */
const DOWNLOADABLE_KINDS = ["photo", "document", "video", "audio", "voice", "sticker"] as const;
type DownloadableKind = (typeof DOWNLOADABLE_KINDS)[number];
const DOWNLOADABLE: ReadonlySet<string> = new Set(DOWNLOADABLE_KINDS);

/** The usual extension for the types Telegram attachments come in; anything else gets none. */
const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "application/pdf": "pdf",
  "application/zip": "zip",
  "application/x-tgsticker": "tgs",
  "text/plain": "txt",
};

/** What `describeMedia` reads from a library media object; the library's own classes satisfy it. */
export interface MediaFacts {
  readonly type: string;
  readonly fileName?: string | null | undefined;
  readonly mimeType?: string | undefined;
  readonly fileSize?: number | undefined;
}

/**
 * Errors raised while a download streams come from the library after the
 * port's guard has returned, so they are mapped here, chunk by chunk, into the
 * same errors the guard gives (a flood wait keeps its seconds).
 */
export async function* mapStreamErrors(mt: Mt, source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  try {
    yield* source;
  } catch (error) {
    throw wrap(mt, error);
  }
}

/**
 * The name, type and size of one attachment, or `invalid_input` when the message
 * has none that can be downloaded. A photo is always a JPEG; a document keeps
 * the sender's file name, and any other attachment gets `<kind>-<message id>`
 * with the extension its mime type usually has.
 */
export function describeMedia(media: MediaFacts | null, messageId: number): Omit<MediaDownload, "bytes"> {
  if (media === null || !DOWNLOADABLE.has(media.type)) {
    throw new PontixError(
      "invalid_input",
      media === null
        ? "That message has no attachment to download."
        : `That message's ${media.type} is not a file that can be downloaded.`,
      { adapterId: "telegram" },
    );
  }
  const mimeType = media.type === "photo" ? "image/jpeg" : media.mimeType || "application/octet-stream";
  const extension = EXTENSIONS[mimeType.toLowerCase()];
  const name =
    media.fileName === undefined || media.fileName === null || media.fileName === ""
      ? `${media.type}-${messageId}${extension === undefined ? "" : `.${extension}`}`
      : media.fileName;
  return { name, mimeType, ...(media.fileSize === undefined ? {} : { size: media.fileSize }) };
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
            isForum: isForum(dialog.peer),
            lastMessage:
              last === null ? null : { id: last.id, date: last.date, text: last.text, mediaType: mediaOf(last) },
          });
        }
        return chats;
      }),
    history: (chat: string, { limit, beforeId, since, topicId }: HistoryOptions) =>
      guard(async () => {
        if (topicId !== undefined) {
          // History has no thread option; a search with an empty query scoped to
          // the thread returns that topic's messages, newest first. Topic 1 (General)
          // goes through the same call. `since` becomes a server-side lower bound.
          const page = await tg.searchMessages({
            chatId: chatRef(chat),
            query: "",
            threadId: topicId,
            limit,
            ...(beforeId === undefined ? {} : { offset: beforeId }),
            ...(since === undefined ? {} : { minDate: since }),
          });
          return page.filter((m) => !m.isService).map(message);
        }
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
    search: ({ query, chat, topicId, limit, since, until }: SearchOptions) =>
      guard(async () => {
        const range = {
          ...(since === undefined ? {} : { minDate: since }),
          ...(until === undefined ? {} : { maxDate: until }),
        };
        const found =
          chat === undefined
            ? await tg.searchGlobal({ query, limit, ...range })
            : await tg.searchMessages({
                chatId: chatRef(chat),
                query,
                limit,
                ...(topicId === undefined ? {} : { threadId: topicId }),
                ...range,
              });
        return found.filter((m) => !m.isService).map(message);
      }),
    listTopics: (chat: string, { limit, query }) =>
      guard(async () => {
        const out: TopicDto[] = [];
        const iterator = tg.iterForumTopics(chatRef(chat), { limit, ...(query === undefined ? {} : { query }) });
        for await (const t of iterator) out.push(topic(t));
        return out;
      }),
    downloadMedia: (chat: string, messageId: number) =>
      guard(async () => {
        const [found] = await tg.getMessages(chatRef(chat), messageId);
        if (found === undefined || found === null) {
          throw new PontixError("invalid_input", "That message was not found in the chat (it may have been deleted).", {
            adapterId: "telegram",
          });
        }
        const media = found.media;
        const info = describeMedia(media, messageId);
        // `describeMedia` has refused everything but the downloadable kinds.
        const location = media as Extract<NonNullable<typeof media>, { type: DownloadableKind }>;
        // Memory only: chunks are handed on, never written.
        return { ...info, bytes: mapStreamErrors(mt, tg.downloadAsIterable(location)) };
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
