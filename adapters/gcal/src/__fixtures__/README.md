# Fixtures

There are two kinds of file here, and they do two different jobs. Neither
replaces the other.

| Files | What they are | What they are for |
| --- | --- | --- |
| `*.live.json` | **Recordings.** Real responses from Google, scrubbed. | Proving the mappers read the shape Google actually sends. |
| `*.hypothesis.json` | **Constructed cases.** Written from the field list in Google's `events` reference. Every value is invented and every address ends in `.test`. | Covering what a recording cannot: values the live account did not happen to have, and what the mappers must drop. |

The hypothesis files are richer than reality on purpose. They carry a recurring
instance, a `tentative` event, an event whose location and description are null,
and one event with `attendees`, `organizer`, `creator`, `conferenceData` and
`hangoutLink` all present. That last one is the only thing proving the mappers
drop other people's identities (`list-events.test.ts`, `create-event.test.ts`).
The live account had none of those, so deleting the invented files would delete
that coverage without any recording standing in for it. The tests that import
them are unchanged.

The recordings have their own tests, in `src/tools/live-fixtures.test.ts`.

## The recordings

- `events.live.json` is a real `events.list` response.
- `event-insert.live.json` is a real `events.insert` response.

Both were recorded on 2026-11-11 against one live account, through exactly what
the connector sends: the list query is `singleEvents=true`, `orderBy=startTime`,
`maxResults=50` (`src/tools/list-events.ts`), and the insert body is what
`src/tools/create-event.ts` builds, with no query parameters. The three events
are synthetic content created for the purpose; no real appointment is in them.

**Scrubbing that was done.** The owner's address was replaced with
`owner@example.test` in `creator.email`, `organizer.email` and the calendar's
`summary`. `htmlLink` was rebuilt, because Google's `eid` base64-encodes the
address, so leaving it would have left the address in. `iCalUID` was normalised.
A verifier checked that the real local-part survives nowhere, including inside
any base64 run.

## What the recordings settled

- **Google omits an unset field rather than sending null.** The all-day event has
  no `description` key and no `location` key at all. This was an explicitly open
  question, namely which fields a real event omits. The mappers already read an
  absent key as null, which is what the live-fixture tests pin.
- **A timed `start` and `end` carry both `dateTime` and `timeZone`**
  (`Europe/Madrid`). `mappers.json` reads only `dateTime`, as text, so the
  `timeZone` sibling is really there and really ignored, and the offset on
  `dateTime` is reported as Google sent it.
- **An all-day event has `start: { date }` and `end: { date }` and no `dateTime`
  sibling.** That is what the `or` rule and the `allDay` `present` rule depend
  on. Here it is `2026-11-14` to `2026-11-15`: one day, with an exclusive end.
- **The list envelope carries** `kind`, `etag`, `summary`, `description`,
  `updated`, `timeZone`, `accessRole`, `defaultReminders` and `items`. It has no
  `nextPageToken`, because there was no second page, and so `truncated` is
  `false` from a real envelope.
- **It also has no `nextSyncToken`, and the connector's own query never will
  receive one.** `list-events.ts` always sends `orderBy=startTime`, and Google
  omits `nextSyncToken` when results are ordered. An earlier ad-hoc probe did
  see `nextSyncToken`; it did not send `orderBy`, so it described a different
  request. Anything that says the connector's live envelope carries it is wrong.
- **The insert response and a list item have an identical key set.** The earlier
  hypothesis was that an insert response carries things a list item does not.
  That is half right: `creator` and `organizer` are filled in by Google on both,
  and the tools drop both. But no `hangoutLink` and no `conferenceData` appeared
  on either. The request asked for no conference and the calendar's defaults
  added none. That shows Google did not add them here. It does not show Google
  never adds them.
- **`reminders` differs per event** (`useDefault: true` on two,
  `useDefault: false` with `overrides` on the all-day one). No mapper reads it,
  and no test depends on it.

In the `pontix capture gcal` report, `recurring` and `truncated` matched
nothing. Both are `present`-kind rules, and the window held no recurring event
and no second page, so nothing was there to match. Absence is the correct answer
for them, not a gap. `pontix capture gcal --write` was then
run and collapsed nothing: every candidate list in `mappers.json` already held
exactly one documented spelling.

The command is named here as it is today, because that is the command a reader
can run. The capture itself predates the rename, which is why the payloads below
still hold an event titled "Creado por conduit via MCP". Those files are what a
real account returned and are never edited to agree with us.

## What the earlier live runs settled

These were observed through the mapped tool output, before the raw responses
were recorded.

- **An empty window returns `items: []`.** The key is present and it is an
  array of length zero. `packages/core/src/mapper.ts:350` throws
  `upstream_changed` when a page mapper's rows key is not an array, and an
  omitted `items` would have turned every quiet week into an error. Google does
  not omit it, so no change is needed in core, and the reason is written down
  here so nobody re-opens it from the same suspicion.
- **`nextPageToken` is absent when there is no next page.** `capture` reports
  it as a field that matched nothing, which reads like a defect and is not one.
- **`calendar.events` alone is enough to list and to insert.** The healthcheck
  (`GET /calendars/primary/events?maxResults=1`) answers 200 with it, and both
  inserts returned 200.
- **An all-day `end` is exclusive on the write side.** `start: 2026-11-14`,
  `end: 2026-11-15`, `allDay: true` came back as exactly those values, so
  passing the convention through unchanged was correct. The all-day event in
  `events.live.json` is synthetic content created for the recording, so it is not
  an independent read of an all-day event Google made itself. Google's own
  reference still does not state the exclusive end outright.
- **A `dateTime` sent with an offset is echoed with that offset.** Only a
  `+01:00` offset was sent; a UTC `Z` instant was not tried.
- **A malformed body never reaches Google.** Three bad requests were refused
  locally, before any HTTP call, so whether a 400 arrives legibly is avoided
  rather than answered. A body that passes local validation and is still refused
  by Google has not been seen.

## Still only one account's worth of evidence

Everything above comes from one account, one calendar, one window and one time
zone. In particular:

- **No recurring event was recorded**, so `recurring: true` is covered only by
  the invented fixture.
- **No `tentative` or `cancelled` event was recorded**, so `status` values other
  than `confirmed` are covered only by the invented fixture.
- **No event with attendees, a conference or a meeting link was recorded.** The
  drop of other people's identities is proven by the invented fixture alone; the
  recordings show only the owner as creator and organizer.
- **Only `Europe/Madrid` and a `+01:00` offset were seen**, and no second page of
  results.

If you record more, add a new `*.live.json` rather than editing these two, and
scrub it the same way.

## Scrubbing a new recording

Scrub before committing: names, email addresses, meeting links and tokens. Check
`htmlLink` in particular, since its `eid` encodes the address, and `iCalUID`.
