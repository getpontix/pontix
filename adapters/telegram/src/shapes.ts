import type { ChatDto, MessageDto, TopicDto } from "./port.js";

/** Longest message text a tool returns; the rest is cut and the cut is said. */
export const MAX_TEXT = 4000;
/** Longest last-message preview in a chat list. */
export const MAX_PREVIEW = 200;

function cut(text: string, max: number, marker: (hidden: number) => string): string {
  // Counted in code points, so a cut never splits a surrogate pair (an emoji).
  const points = Array.from(text);
  if (points.length <= max) return text;
  return `${points.slice(0, max).join("")}${marker(points.length - max)}`;
}

export function truncateText(text: string): string {
  return cut(text, MAX_TEXT, (hidden) => `\n[truncated: ${hidden} more characters]`);
}

function preview(text: string, mediaType: string | null): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat === "") return mediaType === null ? "" : `[${mediaType}]`;
  return cut(flat, MAX_PREVIEW, () => "…");
}

export function toChat(chat: ChatDto) {
  return {
    id: chat.id,
    title: chat.title,
    type: chat.kind,
    ...(chat.username === null ? {} : { username: chat.username }),
    unreadCount: chat.unreadCount,
    isPinned: chat.isPinned,
    isForum: chat.isForum,
    ...(chat.lastMessage === null
      ? {}
      : {
          lastMessage: {
            id: chat.lastMessage.id,
            date: chat.lastMessage.date.toISOString(),
            preview: preview(chat.lastMessage.text, chat.lastMessage.mediaType),
          },
        }),
  };
}

export function toMessage(message: MessageDto, options: { withChat: boolean }) {
  return {
    id: message.id,
    date: message.date.toISOString(),
    sender: message.sender === null ? null : { ...message.sender, username: message.sender.username ?? undefined },
    text: truncateText(message.text),
    ...(message.mediaType === null ? {} : { mediaType: message.mediaType }),
    ...(message.replyToId === null ? {} : { replyToId: message.replyToId }),
    ...(message.topicId === null ? {} : { topicId: message.topicId }),
    forwarded: message.forwarded,
    outgoing: message.outgoing,
    ...(options.withChat ? { chat: message.chat } : {}),
  };
}

export function toTopic(topic: TopicDto) {
  return {
    id: topic.id,
    title: topic.title,
    closed: topic.closed,
    pinned: topic.pinned,
    ...(topic.lastMessageDate === null ? {} : { lastMessageDate: topic.lastMessageDate.toISOString() }),
  };
}
