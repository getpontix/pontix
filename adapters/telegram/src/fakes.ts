import { vi, type Mock } from "vitest";
import type { AdapterContext } from "@pontix/core/adapter";
import type { ChatDto, MessageDto, TelegramBackend, TelegramPort, TopicDto } from "./port.js";

/** Test doubles shared by the suites. Not built into the package. */
export function message(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    id: 10,
    date: new Date("2026-11-20T10:00:00.000Z"),
    text: "hello",
    sender: { id: 7, name: "Ana", username: "ana" },
    mediaType: null,
    replyToId: null,
    topicId: null,
    forwarded: false,
    outgoing: false,
    chat: { id: -100123, title: "Team" },
    ...overrides,
  };
}

export function chat(overrides: Partial<ChatDto> = {}): ChatDto {
  return {
    id: -100123,
    title: "Team",
    kind: "supergroup",
    username: null,
    unreadCount: 2,
    isPinned: false,
    isForum: false,
    lastMessage: { id: 10, date: new Date("2026-11-20T10:00:00.000Z"), text: "hi", mediaType: null },
    ...overrides,
  };
}

export function topic(overrides: Partial<TopicDto> = {}): TopicDto {
  return {
    id: 5,
    title: "España",
    closed: false,
    pinned: false,
    lastMessageDate: new Date("2026-11-21T09:00:00.000Z"),
    ...overrides,
  };
}

export function fakePort(overrides: Partial<TelegramPort> = {}) {
  const port = {
    me: vi.fn(async () => ({ id: 1, name: "Me", username: null })),
    listChats: vi.fn(async () => [chat()]),
    history: vi.fn(async () => [message()]),
    search: vi.fn(async () => [message()]),
    listTopics: vi.fn(async () => [topic()]),
    downloadMedia: vi.fn(async () => ({
      name: "report.pdf",
      mimeType: "application/pdf",
      size: 3,
      bytes: (async function* () {
        yield new Uint8Array([1, 2, 3]);
      })(),
    })),
    exportSession: vi.fn(async () => "session-1"),
    close: vi.fn(async () => undefined),
    ...overrides,
  } satisfies TelegramPort;
  return port;
}

export function fakeBackend(port: TelegramPort = fakePort(), login: string = "new-session") {
  const backend = {
    connect: vi.fn(async () => port),
    loginByQr: vi.fn(async (options: Parameters<TelegramBackend["loginByQr"]>[0]) => {
      options.onUrl("tg://login?token=abc");
      return login;
    }),
  } satisfies TelegramBackend;
  return backend;
}

/** The context's spies, typed by hand: declarations cannot name vitest's inferred mock types. */
export interface FakeContext {
  context: AdapterContext;
  warn: Mock;
  persistCredential: Mock<() => Promise<undefined>>;
  /** `context.files.save`: unset, so a test that stores a file says what comes back. */
  saveFile: Mock;
  acquire: Mock<() => Promise<undefined>>;
}

export function fakeContext(
  credentials: Record<string, string> = { apiId: "12345", apiHash: "hash", session: "session-1" },
): FakeContext {
  const warn = vi.fn();
  const persistCredential = vi.fn(async () => undefined);
  const acquire = vi.fn(async () => undefined);
  const saveFile = vi.fn();
  const context = {
    credentials,
    logger: { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() },
    limiter: { acquire },
    persistCredential,
    files: { save: saveFile },
  } as unknown as AdapterContext;
  return { context, warn, persistCredential, acquire, saveFile };
}
