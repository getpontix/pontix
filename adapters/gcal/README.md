# @conduit/adapter-gcal

Status: **signs in, starts, lists events and creates them**, and is verified
(`verifiedAt: 2026-11-11`). That day `conduit capture gcal` ran against a live
account and `conduit capture gcal --write` collapsed nothing, because every
candidate list in `mappers.json` already held exactly one documented spelling.
Two scrubbed recordings of real responses are committed as
`src/__fixtures__/*.live.json`. This is one account, one calendar, one window and
one time zone: no recurring or `tentative` event was recorded, so those paths
are still covered only by invented fixtures. See `src/__fixtures__/README.md`.

- Source kind: `official_api` — Google publishes the API, its schema and its terms.
- Access: your own calendar, with an OAuth client you create yourself.
- Hosts: `https://oauth2.googleapis.com` (tokens), `https://www.googleapis.com/calendar/v3` (everything else).

## Terms

[Google APIs Terms of Service](https://developers.google.com/terms) and the
[Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy).

**They do not prohibit this.** §2(c) permits access "by the means described in
the documentation of that API", using credentials Google assigned you, and that
is exactly what happens here: the documented REST API, over an OAuth client you
created, against your own calendar. The other connectors here — `mercadona`,
`playtomic`, `wallapop` — all declare `private_api` and read endpoints their
services never published. This one is the exception, and saying so is the point
of this section.

The conditions land on **you**, not on this code, because the Google Cloud
project and the OAuth client are yours — you accepted these terms when you
created them:

- **§2(d)** lets Google set limits and asks you not to circumvent them. The
  default rate limit here is deliberately low. Raising it is your decision.
- **§5(e)** forbids building permanent copies of content the API returns. This
  connector keeps none: it maps a response into a tool result and forgets it.
  Nothing is cached and nothing is written to disk.
- **§3(d)** binds you to the User Data Policy, whose Limited Use rules say to
  "limit your use of data to providing or improving user-facing features", and
  prohibit transferring user data to "third parties like advertising platforms,
  data brokers" or using it to serve ads.

That last one deserves a sentence rather than a link, because the obvious
reading is not the whole picture. A model provider is not an advertising
platform or a data broker, so the prohibition is not aimed at what this does.
But `gcal_list_events` hands event titles, descriptions and locations to
whatever model your MCP client talks to, and the Limited Use rules also say not
to let humans read the data without the user's clear agreement. You are that
user and this is that agreement — knowingly given, which is the part worth
making explicit before you point this at a calendar that holds other people's
business. `docs/legal.md` says the same about every connector here.

## Credentials

| Variable | Required | Notes |
| --- | --- | --- |
| `CONDUIT_GCAL_CLIENT_ID` | yes | OAuth client id of **your own** Google Cloud project |
| `CONDUIT_GCAL_CLIENT_SECRET` | yes | Secret. Stays in your environment, never in the repo |
| `CONDUIT_GCAL_REFRESH_TOKEN` | yes | Secret. Obtained out of band; see below |

conduit cannot ship an OAuth client. The repository is public, so a client
secret committed here would not be one — the same reason `gcloud` and `rclone`
make you create your own.

## Getting a refresh token

There is no browser step at runtime. Create an OAuth client in your own Google
Cloud project, enable the Calendar API, and obtain a refresh token for it with
the scopes the tools will need (`https://www.googleapis.com/auth/calendar.events`
covers reading and creating events). The token is then a credential like any
other.

**A project in "Testing" publishing status issues refresh tokens that expire
after 7 days.** This is the failure you will actually hit. When it happens the
connector answers `auth_required` with a message naming that cause, and does not
retry: obtain a new token and replace the credential, and a running server picks
it up on its own. Moving the project out of "Testing" stops the expiry; Google
classifies Calendar scopes as sensitive, which brings its own verification.

## Authentication

`login` is one request: `POST /token` with `grant_type=refresh_token`, sent as
`application/x-www-form-urlencoded`. The response carries an access token and
`expires_in`, which becomes the expiry core renews against — before a request
fails, not after.

There is no separate `renew`. The refresh token **is** the renewal: it never
changes, and every new access token comes from this same exchange.

Two details are load-bearing, and both are pinned by tests:

- **A 400 from the token endpoint is reported as an operator action.**
  `HttpClient` keeps only the status of a failed response, so the connector
  reads `400` as `invalid_grant`. Left alone it would arrive as "the service did
  not answer", and be retried on every call.

- **The 7-day explanation survives the latch.** When the exchange is refused
  this connector raises `auth_required` carrying its own sentence about a
  project left in Testing. `AuthSession` latches that failure and keeps the
  connector's wording instead of substituting its generic one, so the operator
  reads the reason rather than "correct them in the control panel". Pinned in
  `packages/core/src/auth.test.ts` and `adapters/gcal/src/session.test.ts`,
  because the behaviour lives in core and only the wording is this connector's.

## Healthcheck

`GET /calendars/primary/events?maxResults=1`, after asking for a token. It is
the event list rather than the calendar list because `calendarList.list`
requires a calendar-list scope (or `calendar` / `calendar.readonly`), and
`calendar.events` — the least needed to create an event — is none of them.

## When a create fails with `outcome_unknown`

`outcome_unknown` means the request was sent once and deliberately **not** sent
again, because repeating it was not safe, so whether Google created the event is
genuinely unknown. It exists so that a retry does not become two calendar
events.

Two things produce it, and a timeout is the one you are most likely to meet:

- Google answered 500, 502, 503 or 504 — the statuses worth retrying, which is
  exactly why this one was not. Any other refusal, such as a 400 or a 404, is
  Google answering and saying no, so the outcome is known and the error is
  `upstream_unavailable`.
- Nothing answered at all: a timeout, a refused connection, a failed DNS
  lookup. Some of those provably never left your machine, but they arrive
  indistinguishable from a request Google read and then dropped, so they are
  reported as unknown rather than guessed at.

**Do not resend.** List the window with `gcal_list_events` and look: if the
event is there, it worked; if it is not, creating it again is safe.

## Tools

| Tool | Reads | Returns |
| --- | --- | --- |
| `gcal_list_events` | Your primary calendar, inside a time window | id, title, start, end, `allDay`, location, description, status, link, `recurring` |
| `gcal_create_event` | **Writes** one event to your primary calendar | the created event, in the shape `gcal_list_events` returns |

`gcal_create_event` is the first tool here that writes, so it is `readOnly: false` and
stays unregistered unless the operator passes `--allow-writes`. It takes a
`title`, a `start`, an `end`, an `allDay` flag, and optionally a `description` and
a `location`. A timed event needs instants with a time zone offset; an all-day
event needs `yyyy-mm-dd` dates, and `end` must be later than `start`. It has no
attendee field: adding one emails another person, so inviting people is not
something it does.

**The window selects events that overlap it**, not events that start inside it:
Google's `timeMin` bounds an event's end and `timeMax` its start, so an event
already under way at `from` is returned. `singleEvents` is always on, so a
recurring event arrives as its occurrences, each marked `recurring: true`.

**An all-day event's `end` is exclusive** — the day after its last day. That is
implied by Google's own example but not stated outright in its reference. A live
create has confirmed it on the write side: `2026-11-14` to `2026-11-15` with
`allDay: true` was stored and echoed back exactly, one single day. That is a
round trip through create, not a read of an all-day event Google made itself. It
is passed on unchanged rather than adjusted — on the way out as well as on the
way in, so `gcal_create_event` takes the same convention `gcal_list_events`
reports.

Attendees, organizers and creators are not returned. They are other people's
identities, and a tool that returns them has to declare `thirdPartyData` and
stays off unless the operator opts in. At most `maxResults` events come back
(default 50, cap 250) and `truncated: true` says there were more; pagination is
not exposed.
