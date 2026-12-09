# @pontix/adapter-telegram

Reads your own Telegram chats through the user API (MTProto), read-only: list chats, read the
messages of one chat, search messages. It signs in as **you**, not as a bot.

- Source kind: `official_api`.
- Status: **unverified against a live account.** It is tested against a fake connection only; a
  live run (`pontix login telegram`, `pontix check telegram`) has not happened yet, so
  `verifiedAt` is absent on purpose.
- Access: read-only. It never sends, edits, deletes or marks a chat as read. On request it
  downloads the attachment of one message into the server's file store (see
  `telegram_download_media`); nothing else is downloaded.

## Read this first

- **Personal use of your own account only.**
- Telegram's [API Terms of Service](https://core.telegram.org/api/terms) restrict how data from
  its platform may be used, including with AI services. Telegram may revoke your `api_id` or
  limit the account if it finds a breach. Read the terms yourself; this README is not legal advice
  and does not make any use compliant.
- The messages in your chats are **other people's data**. Passing them to an AI service is your
  decision and your responsibility.
- **No warranty. You use this at your own risk.**
- The session string is equivalent to **full access to your account**. Treat it like a password.

`pontix login telegram` shows this notice and stops unless you accept it, before it contacts
Telegram.

## Setup

1. Sign in at [my.telegram.org](https://my.telegram.org), open **API development tools** and create
   an app. You get an `api_id` and an `api_hash`. They are yours; each operator uses their own.
2. In the Pontix panel, press **Connect** on the Telegram row. It shows the notice, asks for the
   `api_id` and `api_hash` if they are not already set, then shows a QR code. From a terminal,
   `pontix login telegram` does the same. The notice and prompts follow the panel's language (or `--lang`, or your terminal's locale): Spanish and English are available, English for anything else. Telegram's two quoted terms stay in English.
3. In Telegram on your phone: **Settings > Devices > Link Desktop Device**, and scan the code. If
   the account has two-step verification, the password is asked for (it is not echoed).
4. The session string is stored in your credential store. Nothing is written to disk by the
   Telegram library. The panel shows the three fields as set; it has no inputs for them, because
   Connect is where each one is asked for. To change the `api_id` or `api_hash`, press Connect
   again.

## Credentials

| Variable | Required | Notes |
| --- | --- | --- |
| `PONTIX_TELEGRAM_API_ID` | yes | A positive number; not a secret; asked for by Connect |
| `PONTIX_TELEGRAM_API_HASH` | yes | Secret; asked for by Connect |
| `PONTIX_TELEGRAM_SESSION` | yes | Secret; written by `pontix login telegram` |

If one of them is set in the environment, `pontix login` refuses to store it, because a stored
value would be shadowed by the variable. Unset it and log in again.

## Tools

| Tool | Read-only | Returns |
| --- | --- | --- |
| `telegram_get_me` | yes | Your id, name and username |
| `telegram_list_chats` | yes | Chats, most recently active first (1-100, archived optional): id, title, type, username, unread count, pinned, forum or not (`isForum`), a preview of the last message (200 characters) |
| `telegram_list_topics` | yes | The topics of a forum group (`isForum`): id, title, closed, pinned, last message date; filter by title with `query`. The General topic is id 1 |
| `telegram_read_messages` | yes | One chat's messages, newest first (1-100), paged with `beforeId`, cut with `since`; one forum topic with `topic`; text cut at 4000 characters and marked; attachment type, not the attachment (see `telegram_download_media`) |
| `telegram_download_media` | yes | The attachment of one message (`chat` and `messageId`: photo, document, video, audio, voice note or sticker), stored on the server and returned as a link: name, type, size, `expiresAt` and a `url` you open in the panel, signed in. The model never receives the file. Kept for `PONTIX_FILES_TTL_DAYS` (7 by default); a file over `PONTIX_FILES_MAX_BYTES` (50 MiB) is refused |
| `telegram_search_messages` | yes | Messages matching a text, in one chat or in all (1-50), with `since` and `until`; `topic` narrows to one forum topic and requires `chat` |

The chat tools return other people's names, messages and files, so they declare third-party data
and stay unregistered until you allow each one in the control panel (or start the server with
`--allow-third-party-data`, which allows every tool).

A chat is referred to by the `id` from `telegram_list_chats` (negative for groups and channels) or
by a public `@username`.

## One connection per account

Telegram revokes a session that is used from two connections at once, so this connector declares
an exclusive session: pontix keeps one live session per account across every `pontix serve`
process on the machine, and a second process reports the account as unavailable until the first
lets go. Run **one shared** `pontix serve --http` and point your clients at it rather than starting
a server per client.

The library may refresh the session while it runs; the connector saves the new string when it
shuts down, only if it changed.

## Errors

| Telegram says | You get |
| --- | --- |
| `AUTH_KEY_UNREGISTERED`, `SESSION_REVOKED`, `AUTH_KEY_DUPLICATED`, `USER_DEACTIVATED`, `USER_DEACTIVATED_BAN` | `auth_failed`, asking you to run `pontix login telegram` |
| `FLOOD_WAIT_n` | `rate_limited` with the wait. The library sleeps by itself for waits up to 10 seconds |
| `CHANNEL_PRIVATE`, `PEER_ID_INVALID`, `USERNAME_NOT_OCCUPIED`, `USERNAME_INVALID` | `invalid_input`: use an id from the chat list |
| anything else | `upstream_unavailable`, with Telegram's code and never message content |

## Dependency

This is the one connector allowed a dependency beyond `@pontix/core`: [`@mtcute/node`](https://mtcute.dev),
pinned to an exact version (`0.32.8`), because MTProto cannot be spoken without a protocol library.
The exception is declared in `packages/cli/src/adapter-contract.ts` with its reason. Only
`MemoryStorage` is used; the library's default SQLite file is never created.

## Upstream API notes

This connector speaks MTProto through `@mtcute/node` (0.32.8), not HTTP. Facts
below were probed against that version.

- **Session string.** It holds only the primary data centre's auth key. The
  library may refresh it while running, so the connector saves it on shutdown when
  it changed. Telegram revokes a session used from two connections at once.
- **QR login** needs updates enabled on the signing-in client. The serving
  client runs with updates disabled.
- **Flood waits.** mtcute normalizes `FLOOD_WAIT_42` to `FLOOD_WAIT_%d` with the
  number in `.seconds`; it sleeps by itself up to 10 seconds. Only `*_WAIT_%d`
  errors carry seconds (`*_MIGRATE_%d` carries `newDc`).
- **Device name.** The session appears in Telegram's device list under the name
  passed in `initConnectionOptions` (set on both clients), otherwise as "mtcute on
  nodejs".
- **Forum topics.** Topics are listed with `iterForumTopics`; `getHistory` has no
  thread option, so a topic's messages come from `searchMessages` with an empty
  query and `threadId`. The General topic is id 1 and a forum message with no topic
  header reports `topicId: 1`. Paging with `beforeId` inside a topic returns strictly
  older messages of that topic (observed). A thread id is not a topic name:
  verify it with `telegram_list_topics` before reading.
- **Service messages** are skipped in reads.
