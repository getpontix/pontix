/**
 * What the connector needs from Telegram, as plain data.
 *
 * The tools, the session and the login speak only these types. Exactly one
 * file (`mtcute.ts`) imports the protocol library and maps its classes into
 * them, so a library upgrade or swap changes one file, and every test here
 * runs against a fake port with no network and no library.
 */

/** The kinds of chat the tools report. `private` is a person; `bot` is a bot account. */
export type ChatKind = "private" | "bot" | "group" | "supergroup" | "channel";

export interface PersonDto {
  /** Marked id: positive for a user, negative for a chat. Usable as a chat reference. */
  readonly id: number;
  readonly name: string;
  readonly username: string | null;
}

export interface MessageDto {
  readonly id: number;
  readonly date: Date;
  readonly text: string;
  /** Null when Telegram gives no sender (anonymous admin, hidden channel post author). */
  readonly sender: PersonDto | null;
  /** The kind of attachment (`photo`, `video`, ...), or null for plain text. */
  readonly mediaType: string | null;
  readonly replyToId: number | null;
  /**
   * The forum topic the message belongs to (the id of the topic's first message;
   * 1 is the General topic), or null outside a forum.
   */
  readonly topicId: number | null;
  readonly forwarded: boolean;
  readonly outgoing: boolean;
  /** The chat the message belongs to. */
  readonly chat: { readonly id: number; readonly title: string };
}

/** One message's attachment, ready to be streamed into the file store. */
export interface MediaDownload {
  /** The sender's file name, or one made from the kind, the message id and the type's usual extension. */
  readonly name: string;
  readonly mimeType: string;
  /** Bytes, when Telegram states it up front; the store refuses a known size over its cap before reading. */
  readonly size?: number;
  /** Lazy: nothing is fetched until the consumer reads. Errors are already in the shared taxonomy's input. */
  readonly bytes: AsyncIterable<Uint8Array>;
}

export interface ChatDto {
  readonly id: number;
  readonly title: string;
  readonly kind: ChatKind;
  readonly username: string | null;
  readonly unreadCount: number;
  readonly isPinned: boolean;
  /** A supergroup with topics (forum mode). */
  readonly isForum: boolean;
  readonly lastMessage: {
    readonly id: number;
    readonly date: Date;
    readonly text: string;
    readonly mediaType: string | null;
  } | null;
}

/** One topic of a forum supergroup. */
export interface TopicDto {
  /** The id of the topic's first message; pass it as `topicId`. The General topic is 1. */
  readonly id: number;
  readonly title: string;
  readonly closed: boolean;
  readonly pinned: boolean;
  /** When the newest message of the topic was sent, when the library reports it. */
  readonly lastMessageDate: Date | null;
}

export interface HistoryOptions {
  readonly limit: number;
  /** Only this forum topic of the chat. */
  readonly topicId?: number;
  /** Only messages older than this id. */
  readonly beforeId?: number;
  /** Stop at the first message older than this instant. */
  readonly since?: Date;
}

export interface SearchOptions {
  readonly query: string;
  /** A chat reference; absent searches every chat. */
  readonly chat?: string;
  /** Only this forum topic; requires `chat`. */
  readonly topicId?: number;
  readonly limit: number;
  readonly since?: Date;
  readonly until?: Date;
}

/** A live, signed-in connection. Read-only by construction: there is no method that writes. */
export interface TelegramPort {
  me(): Promise<PersonDto>;
  listChats(options: { readonly limit: number; readonly includeArchived: boolean }): Promise<readonly ChatDto[]>;
  /** Newest first. `chat` is a marked id as text, or a username with or without `@`. */
  history(chat: string, options: HistoryOptions): Promise<readonly MessageDto[]>;
  search(options: SearchOptions): Promise<readonly MessageDto[]>;
  /** The topics of a forum supergroup, optionally filtered by title. */
  listTopics(chat: string, options: { readonly limit: number; readonly query?: string }): Promise<readonly TopicDto[]>;
  /**
   * The attachment of one message, streamed. Throws `invalid_input` when the message
   * does not exist or carries nothing downloadable (text, a poll, a location).
   */
  downloadMedia(chat: string, messageId: number): Promise<MediaDownload>;
  /** The session string as it is now; the library may have refreshed it while running. */
  exportSession(): Promise<string>;
  close(): Promise<void>;
}

export interface ConnectOptions {
  readonly apiId: number;
  readonly apiHash: string;
  readonly session: string;
}

export interface QrLoginOptions {
  readonly apiId: number;
  readonly apiHash: string;
  /** Called with the `tg://login?token=...` link each time it changes (every ~30 s). */
  readonly onUrl: (url: string) => void;
  /** Asked for only when the account has two-step verification. */
  readonly password: () => Promise<string>;
  readonly onInvalidPassword: () => void;
  readonly signal: AbortSignal;
}

/** Everything that touches Telegram's network, behind one injectable seam. */
export interface TelegramBackend {
  connect(options: ConnectOptions): Promise<TelegramPort>;
  /** Signs in by QR on a separate client and returns the new session string. */
  loginByQr(options: QrLoginOptions): Promise<string>;
}

/**
 * A Telegram RPC error, stripped of the library's class. `text` is Telegram's
 * own code (`FLOOD_WAIT_30`, `AUTH_KEY_UNREGISTERED`); `seconds` is present for
 * a flood wait. Never carries message content.
 */
export class TelegramRpcError extends Error {
  readonly text: string;
  readonly seconds: number | undefined;

  constructor(text: string, seconds?: number) {
    super(text);
    this.name = "TelegramRpcError";
    this.text = text;
    this.seconds = seconds;
  }
}
