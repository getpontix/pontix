# Fixtures

Files named `*.hypothesis.json` are **not recordings**. They were written from
the field list in Google's `events` reference: they describe the shape the
mappers expect, not what the service sent. Every value is invented, and every
address ends in `.test`.

## What a live account has now settled

A real `events.list` ran on 2026-11-11 against one account. It is one account
and one calendar, so it settles what it saw and nothing more — but what it saw
was checked rather than assumed:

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

Still open, because only a read has run:

- that an all-day event's `end.date` is the day **after** its last day — implied
  by Google's own example, not stated outright in the reference;
- which fields a real event omits.

`event-insert.hypothesis.json` is the response to `events.insert`, which the
reference says is an Event resource. **No write has run yet**, so everything
below is still hypothesis. A live run of `gcal_create_event` has to settle:

- that an all-day `end.date` sent as the day **after** the last day is stored
  and echoed back as exactly that, so the write side is exclusive too;
- what the insert response carries that a list item does not (`creator` and
  `organizer` are filled in by Google, and a calendar's defaults may add a
  `hangoutLink` or `conferenceData` the request never asked for);
- that a `dateTime` sent in UTC is echoed with that offset or the calendar's
  own, and that the mapper reads either;
- that the refusal for a malformed body arrives as a 400 the connector reports
  legibly, and that `calendar.events` is enough scope to insert.

Replace each file with a real, scrubbed capture once a live call succeeds, and
drop the `.hypothesis` suffix. `attendees`, `organizer`, `creator`,
`conferenceData` and `hangoutLink` are in both fixtures on purpose:
the tool must not return them, and a fixture without them could not prove it.

Scrub before committing: names, email addresses, meeting links and tokens.
