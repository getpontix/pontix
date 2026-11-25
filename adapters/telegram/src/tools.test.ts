import { describe, expect, it, vi } from "vitest";
import adapterDefault, { createTelegramAdapter } from "./index.js";
import { chat, fakeBackend, fakeContext, fakePort, message, topic } from "./fakes.js";
import { TelegramRpcError } from "./port.js";
import { MAX_PREVIEW, MAX_TEXT } from "./shapes.js";
import { getMe } from "./tools/get-me.js";
import { listChats } from "./tools/list-chats.js";
import { listTopics } from "./tools/list-topics.js";
import { readMessages } from "./tools/read-messages.js";
import { searchMessages } from "./tools/search-messages.js";
import { createTelegramSession } from "./session.js";

async function sessionWith(port = fakePort()) {
  const { context } = fakeContext();
  return { port, session: await createTelegramSession(context, fakeBackend(port)), context };
}

describe("the manifest", () => {
  const adapter = createTelegramAdapter(fakeBackend());

  it("declares what it is", () => {
    expect(adapter).toMatchObject({
      id: "telegram",
      displayName: "Telegram",
      homepage: "https://core.telegram.org/api/terms",
      sourceKind: "official_api",
      category: "messaging",
      exclusiveSession: true,
    });
    expect(adapter.country).toBeUndefined();
    expect(adapter.interactiveLogin).toBeTypeOf("function");
    expect(adapterDefault.id).toBe("telegram");
  });

  it("declares the three credentials, only the hash and session secret", () => {
    expect(adapter.credentials.fields.map((f) => [f.name, f.env, f.secret, f.required])).toEqual([
      ["apiId", "PONTIX_TELEGRAM_API_ID", false, true],
      ["apiHash", "PONTIX_TELEGRAM_API_HASH", true, true],
      ["session", "PONTIX_TELEGRAM_SESSION", true, true],
    ]);
  });

  it("marks only the session as produced by the login", () => {
    expect(adapter.credentials.fields.filter((f) => f.setBy === "login").map((f) => f.name)).toEqual(["apiId", "apiHash", "session"]);
  });

  it("has five read-only tools, four of them declaring third-party data", () => {
    expect(adapter.tools.map((t) => t.name)).toEqual(["get_me", "list_chats", "list_topics", "read_messages", "search_messages"]);
    expect(adapter.tools.every((t) => t.readOnly)).toBe(true);
    expect(adapter.tools.filter((t) => t.thirdPartyData !== undefined).map((t) => t.name)).toEqual([
      "list_chats",
      "list_topics",
      "read_messages",
      "search_messages",
    ]);
    expect(getMe.thirdPartyData).toBeUndefined();
    expect(listChats.thirdPartyData).toEqual(["names", "message_previews"]);
    expect(listTopics.thirdPartyData).toEqual(["names"]);
    expect(readMessages.thirdPartyData).toEqual(["names", "messages"]);
    expect(searchMessages.thirdPartyData).toEqual(["names", "messages"]);
  });

  it("describes every tool in English and Spanish", () => {
    for (const tool of adapter.tools) {
      expect(tool.description.length).toBeGreaterThan(20);
      expect(tool.descriptions?.["es"]?.length).toBeGreaterThan(20);
    }
  });

  it("connects the session through the injected backend", async () => {
    const backend = fakeBackend();
    await createTelegramAdapter(backend).createSession(fakeContext().context);
    expect(backend.connect).toHaveBeenCalledOnce();
  });
});

describe("get_me", () => {
  it("returns id, name and username only", async () => {
    const { session } = await sessionWith(fakePort({ me: async () => ({ id: 1, name: "Me", username: "me" }) }));
    expect(await getMe.execute(session, {}, {} as never)).toEqual({ id: 1, name: "Me", username: "me" });
  });
});

describe("list_chats", () => {
  it("validates limits and applies defaults", () => {
    expect(listChats.input.parse({})).toEqual({ limit: 30, includeArchived: false });
    for (const limit of [0, 101, 1.5, "5"]) expect(listChats.input.safeParse({ limit }).success).toBe(false);
  });

  it("maps a chat and passes the options through", async () => {
    const { session, port } = await sessionWith();
    const out = await listChats.execute(session, { limit: 5, includeArchived: true }, {} as never);
    expect(port.listChats).toHaveBeenCalledWith({ limit: 5, includeArchived: true });
    expect(out).toEqual([
      {
        id: -100123,
        title: "Team",
        type: "supergroup",
        unreadCount: 2,
        isPinned: false,
        isForum: false,
        lastMessage: { id: 10, date: "2026-11-20T10:00:00.000Z", preview: "hi" },
      },
    ]);
  });

  it("reports a forum group as isForum", async () => {
    const { session } = await sessionWith(fakePort({ listChats: async () => [chat({ isForum: true })] }));
    const [one] = (await listChats.execute(session, { limit: 30, includeArchived: false }, {} as never)) as Record<
      string,
      unknown
    >[];
    expect(one).toMatchObject({ isForum: true });
  });

  it("includes the username when there is one, and omits a missing last message", async () => {
    const { session } = await sessionWith(
      fakePort({ listChats: async () => [chat({ username: "team", lastMessage: null, kind: "channel" })] }),
    );
    const [one] = (await listChats.execute(session, { limit: 30, includeArchived: false }, {} as never)) as Record<
      string,
      unknown
    >[];
    expect(one).toMatchObject({ username: "team", type: "channel" });
    expect(one).not.toHaveProperty("lastMessage");
  });

  it("flattens and cuts the preview, and names media when there is no text", async () => {
    const long = "word ".repeat(100);
    const { session } = await sessionWith(
      fakePort({
        listChats: async () => [
          chat({ lastMessage: { id: 1, date: new Date(0), text: `a\n\n  b ${long}`, mediaType: null } }),
          chat({ lastMessage: { id: 2, date: new Date(0), text: "", mediaType: "photo" } }),
        ],
      }),
    );
    const out = (await listChats.execute(session, { limit: 30, includeArchived: false }, {} as never)) as {
      lastMessage: { preview: string };
    }[];
    expect(out[0]?.lastMessage.preview.startsWith("a b word")).toBe(true);
    expect(Array.from(out[0]?.lastMessage.preview ?? "").length).toBe(MAX_PREVIEW + 1);
    expect(out[1]?.lastMessage.preview).toBe("[photo]");
  });

  it("maps an upstream failure", async () => {
    const { session } = await sessionWith(
      fakePort({ listChats: async () => Promise.reject(new TelegramRpcError("FLOOD_WAIT_3", 3)) }),
    );
    await expect(listChats.execute(session, { limit: 30, includeArchived: false }, {} as never)).rejects.toMatchObject({
      code: "rate_limited",
    });
  });
});

describe("list_topics", () => {
  it("validates the chat and the limit, and applies the default", () => {
    expect(listTopics.input.parse({ chat: "-100123" })).toEqual({ chat: "-100123", limit: 50 });
    expect(listTopics.input.safeParse({ chat: "not a chat" }).success).toBe(false);
    expect(listTopics.input.safeParse({ chat: "-100123", limit: 101 }).success).toBe(false);
    expect(listTopics.input.safeParse({ chat: "-100123", query: "  " }).success).toBe(false);
  });

  it("passes the options through and maps a topic", async () => {
    const { session, port } = await sessionWith();
    const out = await listTopics.execute(session, { chat: "-100123", query: "esp", limit: 5 }, {} as never);
    expect(port.listTopics).toHaveBeenCalledWith("-100123", { limit: 5, query: "esp" });
    expect(out).toEqual([
      { id: 5, title: "España", closed: false, pinned: false, lastMessageDate: "2026-11-21T09:00:00.000Z" },
    ]);
  });

  it("omits the query when absent and the date when unknown", async () => {
    const { session, port } = await sessionWith(fakePort({ listTopics: vi.fn(async () => [topic({ lastMessageDate: null })]) }));
    const [one] = (await listTopics.execute(session, { chat: "-100123", limit: 50 }, {} as never)) as Record<string, unknown>[];
    expect(one).not.toHaveProperty("lastMessageDate");
    expect(port.listTopics).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ query: expect.anything() }));
  });

  it("maps an inaccessible chat to invalid input", async () => {
    const { session } = await sessionWith(
      fakePort({ listTopics: async () => Promise.reject(new TelegramRpcError("CHANNEL_PRIVATE")) }),
    );
    await expect(listTopics.execute(session, { chat: "-100123", limit: 50 }, {} as never)).rejects.toMatchObject({
      code: "invalid_input",
    });
  });
});

describe("read_messages", () => {
  it.each(["-100123456", "12345", "@some_name", "some_name"])("accepts the chat %s", (chat) => {
    expect(readMessages.input.safeParse({ chat }).success).toBe(true);
  });

  it.each(["", "a", "https://t.me/x", "me; drop", "@@x", "-"])("refuses the chat %j", (chat) => {
    expect(readMessages.input.safeParse({ chat }).success).toBe(false);
  });

  it("bounds the limit, requires a positive beforeId and an ISO since", () => {
    expect(readMessages.input.parse({ chat: "12345" }).limit).toBe(30);
    for (const bad of [{ limit: 0 }, { limit: 101 }, { beforeId: 0 }, { beforeId: -1 }, { since: "yesterday" }, { since: "" }]) {
      expect(readMessages.input.safeParse({ chat: "12345", ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
    expect(readMessages.input.parse({ chat: "12345", since: "2026-11-01" }).since).toEqual(new Date("2026-11-01"));
  });

  it("passes only what was given to the port", async () => {
    const { session, port } = await sessionWith();
    await readMessages.execute(session, readMessages.input.parse({ chat: "12345" }), {} as never);
    expect(port.history).toHaveBeenLastCalledWith("12345", { limit: 30 });
    const since = new Date("2026-11-01");
    await readMessages.execute(session, { chat: "@x_name", limit: 5, beforeId: 9, since }, {} as never);
    expect(port.history).toHaveBeenLastCalledWith("@x_name", { limit: 5, beforeId: 9, since });
  });

  it("maps a message, omitting what is absent", async () => {
    const { session } = await sessionWith();
    const [one] = (await readMessages.execute(session, { chat: "12345", limit: 30 }, {} as never)) as Record<
      string,
      unknown
    >[];
    expect(one).toEqual({
      id: 10,
      date: "2026-11-20T10:00:00.000Z",
      sender: { id: 7, name: "Ana", username: "ana" },
      text: "hello",
      forwarded: false,
      outgoing: false,
    });
  });

  it("carries media type, reply, forwarded and a null sender", async () => {
    const { session } = await sessionWith(
      fakePort({
        history: async () => [message({ sender: null, mediaType: "photo", replyToId: 4, forwarded: true, outgoing: true })],
      }),
    );
    const [one] = await readMessages.execute(session, { chat: "12345", limit: 30 }, {} as never) as Record<string, unknown>[];
    expect(one).toMatchObject({ sender: null, mediaType: "photo", replyToId: 4, forwarded: true, outgoing: true });
  });

  it("cuts a long text and says so", async () => {
    const { session } = await sessionWith(fakePort({ history: async () => [message({ text: "x".repeat(MAX_TEXT + 50) })] }));
    const [one] = (await readMessages.execute(session, { chat: "12345", limit: 30 }, {} as never)) as { text: string }[];
    expect(one?.text.startsWith("x".repeat(MAX_TEXT))).toBe(true);
    expect(one?.text).toContain("[truncated: 50 more characters]");
  });

  it("does not cut inside an emoji", async () => {
    const { session } = await sessionWith(fakePort({ history: async () => [message({ text: "😀".repeat(MAX_TEXT + 1) })] }));
    const [one] = (await readMessages.execute(session, { chat: "12345", limit: 30 }, {} as never)) as { text: string }[];
    expect(one?.text.startsWith("😀".repeat(MAX_TEXT))).toBe(true);
    expect(one?.text).not.toContain("�");
  });

  it("leaves a text at the limit alone", async () => {
    const text = "y".repeat(MAX_TEXT);
    const { session } = await sessionWith(fakePort({ history: async () => [message({ text })] }));
    const [one] = (await readMessages.execute(session, { chat: "12345", limit: 30 }, {} as never)) as { text: string }[];
    expect(one?.text).toBe(text);
  });

  it("scopes the read to one topic and reports each message's topicId", async () => {
    const { session, port } = await sessionWith(fakePort({ history: vi.fn(async () => [message({ topicId: 5 })]) }));
    const out = await readMessages.execute(session, { chat: "-100123", limit: 30, topic: 5 }, {} as never);
    expect(port.history).toHaveBeenCalledWith("-100123", { limit: 30, topicId: 5 });
    expect(out).toMatchObject([{ id: 10, topicId: 5 }]);
  });

  it("omits topicId outside a forum and the topic option when absent", async () => {
    const { session, port } = await sessionWith();
    const [one] = (await readMessages.execute(session, { chat: "-100123", limit: 30 }, {} as never)) as Record<string, unknown>[];
    expect(one).not.toHaveProperty("topicId");
    expect(port.history).toHaveBeenCalledWith("-100123", { limit: 30 });
    expect(readMessages.input.safeParse({ chat: "-100123", topic: 0 }).success).toBe(false);
  });

  it("maps an inaccessible chat to invalid input", async () => {
    const { session } = await sessionWith(
      fakePort({ history: async () => Promise.reject(new TelegramRpcError("CHANNEL_PRIVATE")) }),
    );
    await expect(readMessages.execute(session, { chat: "12345", limit: 30 }, {} as never)).rejects.toMatchObject({
      code: "invalid_input",
    });
  });
});

describe("search_messages", () => {
  it("requires a non-empty query, trimmed, and bounds the limit to 50", () => {
    expect(searchMessages.input.safeParse({ query: "" }).success).toBe(false);
    expect(searchMessages.input.safeParse({ query: "   " }).success).toBe(false);
    expect(searchMessages.input.safeParse({ query: "x", limit: 51 }).success).toBe(false);
    expect(searchMessages.input.parse({ query: "  x  " })).toEqual({ query: "x", limit: 20 });
  });

  it("searches everywhere without a chat, and passes the range", async () => {
    const { session, port } = await sessionWith();
    await searchMessages.execute(session, searchMessages.input.parse({ query: "x" }), {} as never);
    expect(port.search).toHaveBeenLastCalledWith({ query: "x", limit: 20 });
    const since = new Date("2026-11-01");
    const until = new Date("2026-11-10");
    await searchMessages.execute(session, { query: "x", chat: "@some_name", limit: 3, since, until }, {} as never);
    expect(port.search).toHaveBeenLastCalledWith({ query: "x", chat: "@some_name", limit: 3, since, until });
  });

  it("scopes a search to one topic of a chat", async () => {
    const { session, port } = await sessionWith();
    await searchMessages.execute(session, { query: "x", chat: "-100123", topic: 5, limit: 20 }, {} as never);
    expect(port.search).toHaveBeenLastCalledWith({ query: "x", chat: "-100123", topicId: 5, limit: 20 });
  });

  it("rejects a topic search without a chat, before touching Telegram", async () => {
    const { session, port } = await sessionWith();
    await expect(searchMessages.execute(session, { query: "x", topic: 5, limit: 20 }, {} as never)).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(port.search).not.toHaveBeenCalled();
  });

  it("adds the chat to each result", async () => {
    const { session } = await sessionWith();
    const [one] = (await searchMessages.execute(session, { query: "x", limit: 20 }, {} as never)) as Record<string, unknown>[];
    expect(one).toMatchObject({ id: 10, chat: { id: -100123, title: "Team" } });
  });
});

describe("every upstream call goes through the limiter", () => {
  it("acquires once per tool call", async () => {
    const { session, context } = await sessionWith();
    const acquire = context.limiter.acquire as unknown as { mock: { calls: unknown[] } };
    await listChats.execute(session, { limit: 1, includeArchived: false }, {} as never);
    await readMessages.execute(session, { chat: "12345", limit: 1 }, {} as never);
    expect(acquire.mock.calls).toHaveLength(2);
  });
});
