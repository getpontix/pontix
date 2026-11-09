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

Replace each file with a real, scrubbed capture once a live call succeeds, and
drop the `.hypothesis` suffix. `attendees`, `organizer`, `creator`,
`conferenceData` and `hangoutLink` are in `events.hypothesis.json` on purpose:
the tool must not return them, and a fixture without them could not prove it.

Scrub before committing: names, email addresses, meeting links and tokens.
