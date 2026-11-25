# Telegram forum topics

## Objective

Let a model read and search one topic of a Telegram forum group (for example
the "España" topic of a large group), and list a group's topics by name.

## Problem and why

The owner asked for the latest approval reported in the "España" topic of a
forum group. The connector has no notion of topics: `telegram_list_chats`,
`telegram_read_messages` and `telegram_search_messages` see the whole group,
so the answer had to be inferred from `replyToId` clusters, and reading the
topic root returned nothing. A guess presented as an answer is worse than no
answer.

## Design

- Port (`src/port.ts`): `ChatDto` gains `isForum`; new `TopicDto`
  (`id`, `title`, `closed`, `pinned`, `lastMessageDate` or similar) and
  `listTopics(chat, { limit, query? })`; `HistoryOptions` and `SearchOptions`
  gain an optional `topicId`; `MessageDto` gains `topicId` (null when none).
- `src/mtcute.ts` is the only file that maps the library (mtcute 0.32.8
  forum-topic APIs: list topics, history/search scoped to a thread).
- Tools: new read-only `telegram_list_topics`; `topic` parameter on
  `telegram_read_messages` and `telegram_search_messages` (search with a
  topic requires a chat); `isForum` in `telegram_list_chats` output.
- Read-only stays true by construction: no write method is added.

## Scope

- In: port, mtcute mapping, fakes, the three tool changes plus the new tool,
  tests, README tool list, Spanish descriptions if tools carry them.
- Out: writing to topics; topic management; panel changes.

## Constraints

- Adapters import only `@pontix/core/adapter`.
- Message text stays marked as third-party content in tool descriptions.
- No network in tests (fake port).

## Tasks

- [ ] T1 port + mtcute + tools + fakes + tests + README (route: delegated
  direct, one writer; trigger: 4+ non-trivial files).
- [ ] T2 live check: list the topics of the owner's forum group and read the
  "España" topic through the shared server.

## Acceptance criteria

- `pnpm --filter @pontix/adapter-telegram build`, `typecheck`, `test` pass.
- Live: `telegram_list_topics` names the group's topics; reading with the
  España topic id returns only that topic's messages.

## Checks

- TDD: not configured; ordinary functional checks. Runner: vitest via
  `pnpm --filter @pontix/adapter-telegram test`.
- Delivery: forecast ~350 authored lines; strategy ask-on-risk; branch
  `feat/telegram-forum-topics` from `feat/connect-owns-login-fields`
  (`61bf616`).
- Review: RDD on (global). First base: `61bf616`.

## Progress

- 2026-11-25: created.

## Next step

T1.
