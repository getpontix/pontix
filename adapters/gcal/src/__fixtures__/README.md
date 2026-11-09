# Fixtures

Files named `*.hypothesis.json` are **not recordings**. Nothing in this
connector has run against a live account, so these were written from the field
list in Google's `events` reference: they describe the shape the mappers expect,
not what the service sent. Every value is invented, and every address ends in
`.test`.

Unlike the other connectors the names are documented rather than guessed, so
what a live run has to settle is narrower:

- what an empty window returns (`items: []`, or no `items` at all);
- that an all-day event's `end.date` is the day **after** its last day — implied
  by Google's own example, not stated outright in the reference;
- which fields a real event omits.

`event-insert.hypothesis.json` is the response to `events.insert`, which the
reference says is an Event resource. A live run of `gcal_create_event` has to
settle:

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
