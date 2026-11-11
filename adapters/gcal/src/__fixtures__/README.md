# Fixtures

Files named `*.hypothesis.json` are **not recordings**. They were written from
the field list in Google's `events` reference: they describe the shape the
mappers expect, not what the service sent. Every value is invented, and every
address ends in `.test`.

## What a live account has now settled

A real `events.list` ran on 2026-11-11 against one account. It is one account
and one calendar, so it settles what it saw and nothing more — but what it saw
was checked rather than assumed (the write side is in the next section):

- **An empty window returns `items: []`.** The key is present and it is an
  array of length zero. This was the open risk: `packages/core/src/mapper.ts:350`
  throws `upstream_changed` when a page mapper's rows key is not an array, and
  an omitted `items` would have turned every quiet week into an error. Google
  does not omit it. No change is needed in core, and the reason that is written
  down here is so nobody re-opens it from the same suspicion.
- **`nextPageToken` is absent when there is no next page.** `capture` reports
  it as a field that matched nothing, which reads like a defect and is not one:
  Google sends it only when more pages exist. The `truncated` mapper is right
  to treat its absence as "nothing was cut off".
- **The live envelope carries** `kind`, `etag`, `summary`, `description`,
  `updated`, `timeZone`, `accessRole`, `defaultReminders`, `items`, and
  `nextSyncToken`. `list_events` maps cleanly over it.
- **`calendar.events` alone is enough to list**, and the healthcheck
  (`GET /calendars/primary/events?maxResults=1`) answers 200 with it.

## What a live write has now settled

`gcal_create_event` ran on 2026-11-11 against the same account, through the real
MCP server (`conduit serve gcal --allow-writes=gcal_create_event`), driven by an
MCP stdio client, with credentials from the encrypted SecretStore. What was
observed is the **mapped tool output**, not the raw Google response:

- **`calendar.events` alone is enough to insert.** Both inserts returned 200
  with only `https://www.googleapis.com/auth/calendar.events`.
- **An all-day `end` is exclusive on the write side.** `start: 2026-11-14`,
  `end: 2026-11-15`, `allDay: true` — one single day — came back as exactly
  `2026-11-14` and `2026-11-15`, `allDay: true`. Google stored and echoed what
  was sent, so passing the convention through unchanged was correct. This is a
  round trip through create. It is not an independent read of a pre-existing
  all-day event that Google itself created, so the earlier read-side doubt, that
  the reference never states the convention outright, is answered for what
  this connector writes and is not separately checked for what it reads.
- **A `dateTime` sent with an offset is echoed with that offset.**
  `2026-11-12T09:00:00+01:00` came back as `2026-11-12T09:00:00+01:00`, and the
  mapper read it without trouble. Only a `+01:00` offset was sent; a UTC `Z`
  instant was not tried.
- **The insert response maps to the same shape a list item has, and leaks
  nothing.** Neither response carried `attendees`, `organizer`, `creator`,
  `hangoutLink` or `conferenceData` through to the tool output. A
  `gcal_list_events` call over the same window returned both events
  byte-identical to what insert returned, with `truncated: false`.
- **A malformed body never reaches Google.** Three bad requests were refused
  locally, before any HTTP call: `end` before `start` and an instant passed with
  `allDay: true` both came back `isError: true` as `invalid_input`, and a
  whitespace-only title was refused by the tool's input schema
  (`MCP error -32602`). So the old question of whether a 400 arrives legibly is
  not answered; it is avoided, because these three cases produce no 400. A body
  that passes local validation and is still refused by Google has not been
  seen.

## Still open

- **The raw envelope of `events.insert` is unrecorded.** Only the mapped output
  was observed. `event-insert.hypothesis.json` is still invented, and so are
  the other `*.hypothesis.json` files. No scrubbed capture of a real insert
  response has been committed, so which raw fields Google adds to an insert
  response, and which it omits from a real event, is unknown at the raw level.
  The "leaks nothing" result above says what the mapper drops, not what Google
  sent.
- **`conduit capture gcal --write` has not been run**, so the mapper candidate
  lists are not collapsed.

That is why `verifiedAt` is unset. The connector has run against a live account,
both read and write, but `docs/adapter-guide.md` asks for a real capture with
the candidate lists collapsed, and the fixtures are still hypothesis.

Replace each file with a real, scrubbed capture, and drop the `.hypothesis`
suffix. `attendees`, `organizer`, `creator`, `conferenceData` and `hangoutLink`
are in both fixtures on purpose: the tool must not return them, and a fixture
without them could not prove it.

Scrub before committing: names, email addresses, meeting links and tokens.
