# @pontix/adapter-gcal

Status: **signs in, starts, lists events, creates them and deletes them**, and is verified
(`verifiedAt: 2026-11-11`, which covers the sign-in, list and create paths
above). `gcal_delete_event` has also run against that account, through the MCP
server rather than by hand: a throwaway event was created, a deliberately wrong
title was refused and left it standing, the right title removed it, a second
call answered `already_deleted`, and an invented id was refused. `verifiedAt`
does not extend to it, and cannot: `pontix capture` runs read-only tools only,
so no capture will ever cover a write. That day `pontix capture gcal` ran against a live
account and `pontix capture gcal --write` collapsed nothing, because every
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
created, against your own calendar. The other connectors here — `mercadona`
and `wallapop` — declare `private_api` and read endpoints their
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
| `PONTIX_GCAL_CLIENT_ID` | yes | OAuth client id of **your own** Google Cloud project |
| `PONTIX_GCAL_CLIENT_SECRET` | yes | Secret. Stays in your environment, never in the repo |
| `PONTIX_GCAL_REFRESH_TOKEN` | yes | Secret. Obtained out of band; see below |

A second calendar account (work, say) uses the `__NAME` suffix on all three, e.g. `PONTIX_GCAL_REFRESH_TOKEN__WORK`; the client id and secret are per account too, so they may be the same values or another project's. See the [CLI README](../../packages/cli/README.md#several-accounts-of-one-service).

Pontix cannot ship an OAuth client. The repository is public, so a client
secret committed here would not be one — the same reason `gcloud` and `rclone`
make you create your own.

## Setting up your Google client

Pontix cannot ship a client (see above), so you create one in your own Google
Cloud project. Google's console menus get renamed now and then; the names below
are the ones its help pages use at the time of writing.

1. **Create a project** in the [Google Cloud console](https://console.cloud.google.com/)
   (any name; a personal project is fine).
2. **Enable the Google Calendar API** for it: *APIs & Services*, *Library*,
   search for "Google Calendar API", *Enable*.
3. **Configure the OAuth consent screen** (*Google Auth platform* in newer
   consoles, *APIs & Services > OAuth consent screen* in older ones). Pick the
   **External** user type, fill in the app name and your contact email, and add
   the Google account whose calendar you will connect as a **test user**.
4. **Create the OAuth client** (*Credentials*, *Create credentials*, *OAuth
   client ID*). The type depends on where the panel runs:

   | Panel runs | Client type | Redirect |
   | --- | --- | --- |
   | On the machine whose browser you use (default, loopback) | **Desktop app** | Nothing to register; Google allows loopback redirects for this type |
   | On another host, behind a proxy or in Docker on a server | **Web application** | Add `<PONTIX_PANEL_PUBLIC_URL>/oauth/callback` under *Authorized redirect URIs*, character for character |

   For the remote case set `PONTIX_PANEL_PUBLIC_URL` on the panel to its
   external address (for example `https://pontix.example.com`); the panel then
   sends exactly `https://pontix.example.com/oauth/callback` as the redirect. A
   mismatch with the registered URI is refused by Google as `redirect_uri_mismatch`.
   See the [panel README](../../packages/panel/README.md#google-calendar-sign-in-on-a-remote-host).
5. **Put the client id and secret where Pontix reads them**: `PONTIX_GCAL_CLIENT_ID`
   and `PONTIX_GCAL_CLIENT_SECRET` in the environment file (table above), or the
   same fields in the panel when it manages credentials. Then press *Sign in with
   Google* in the panel, or obtain the refresh token yourself as described below.

### Testing mode and the 7-day expiry

A new project's consent screen starts in **Testing**. Google states that
authorizations by a test user expire seven days after consent, and that a
refresh token received for them expires too
([consent screen help](https://support.google.com/cloud/answer/15549945)).
That is the failure you would otherwise hit a week later: the connector answers
`auth_required`, naming this cause.

To avoid it, set the publishing status to **In production** (*Audience*, *Publish
app*). Google then no longer limits authorizations to test users. Calendar scopes
are sensitive, so the app is **unverified**: Google shows a "Google hasn't verified
this app" warning when you sign in, and you continue through *Advanced*. For a
client only you use, that warning is expected and you do not need to submit the
app for verification. Google's pages say verification may be required for
sensitive scopes if you open the app to other users; this has not been measured
here beyond the single-account case. After publishing, sign in again to get a
refresh token that is not tied to the Testing window.

## Getting a refresh token

There is no browser step at runtime. Create an OAuth client in your own Google
Cloud project, enable the Calendar API, and obtain a refresh token for it with
the scopes the tools will need (`https://www.googleapis.com/auth/calendar.events`
covers reading, creating and deleting events — the delete was measured on
2026-11-11, with that scope and no other, and Google answered 204). The token
is then a credential like any
other.

From a terminal, `pontix login gcal` does the sign-in:

```bash
pontix login gcal [--port <n>] [--account <name>]
```

It prints a Google authorization address (and tries to open it in a browser; the
address is printed either way), waits for Google to redirect to
`http://127.0.0.1:<port>/oauth/callback`, exchanges the code with PKCE and stores
the refresh token. It waits five minutes, and on a refusal or a timeout it stores
nothing and exits with status 1. A callback carrying another sign-in's state is
turned away in the browser and the command keeps waiting. The client id and secret are
read from `PONTIX_GCAL_CLIENT_ID` and `PONTIX_GCAL_CLIENT_SECRET` (the environment
or `--env-file`), or from the credential store, where a stored value wins.

- **Desktop app** client (recommended): Google accepts any loopback port, so no
  flag is needed and the port is chosen for you.
- **Web application** client: Google requires the redirect to match a registered
  URI exactly. Register `http://127.0.0.1:<port>/oauth/callback` and pass the same
  `--port <port>`.

The listener binds `127.0.0.1` only, so the browser must run on the machine where
you run the command.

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

## When a write fails with `outcome_unknown`

`outcome_unknown` means the request was sent once and deliberately **not** sent
again, because repeating it was not safe, so whether Google acted on it is
genuinely unknown. `gcal_create_event` and `gcal_delete_event` both raise it, for
the same reason: a retry of a create becomes two calendar events, and a retry of
a delete that had landed sees `410 Gone` and would hand a successful delete back
as a failure.

Two things produce it, and a timeout is the one you are most likely to meet:

- Google answered 500, 502, 503 or 504 — the statuses worth retrying, which is
  exactly why this one was not. Any other refusal, such as a 400 or a 404, is
  Google answering and saying no, so the outcome is known and the error is
  `upstream_unavailable`.
- Nothing answered at all: a timeout, a refused connection, a failed DNS
  lookup. Some of those provably never left your machine, but they arrive
  indistinguishable from a request Google read and then dropped, so they are
  reported as unknown rather than guessed at.

**Do not resend either one.** How to settle it differs, and the two cases are not
interchangeable.

**A create.** List the window with `gcal_list_events` and look: if the event is
there, it worked; if it is not, creating it again is safe. There is no id to ask
about, because a failed create never returned one.

**A delete is easier, because the id is known and a deleted event is not
destroyed.** On 2026-11-11, against one account, one calendar and one window,
`DELETE` on an existing event answered `204`, the same id again answered `410`,
and a `GET` of the event after deleting it answered `200` with `status:
"cancelled"` and its other fields intact. Google keeps a tombstone. That gives
two ways to settle it:

- **The model** calls `gcal_list_events` over the event's window. This works
  *because* the list hides cancelled events (it sends no `showDeleted`): if the
  delete landed the event is cancelled and absent, and if it did not land the
  event is live and present. Absence means it worked. This was measured both
  ways: a list over the window returned zero items while a `GET` by id returned
  the full event.
- **You**, the operator, can read it directly with one request,
  `GET /calendars/primary/events/<id>`, and look at `status`: `cancelled` means
  the delete landed, `confirmed` means it did not. No tool exposes that read, so
  it needs `curl` and an access token of your own.

Both answers are correct; they are for different readers. Calling
`gcal_delete_event` again is not the way to find out, but it is also not harmful:
it reads the event first, so a delete that had landed comes back as
`already_deleted` (`src/tools/delete-event.ts:139`) and one that had not is sent
again.

## Tools

| Tool | Reads | Returns |
| --- | --- | --- |
| `gcal_list_events` | Your primary calendar, inside a time window | id, title, start, end, `allDay`, location, description, status, link, `recurring` |
| `gcal_create_event` | **Writes** one event to your primary calendar | the created event, in the shape `gcal_list_events` returns |
| `gcal_delete_event` | **Writes**: deletes one event from your primary calendar, by `id` and `title` | `id`, `title`, and `outcome`: `deleted` or `already_deleted` |

`gcal_create_event` and `gcal_delete_event` write, so both are `readOnly: false`
and stay unregistered unless the operator passes `--allow-writes`.
`gcal_create_event` takes a
`title`, a `start`, an `end`, an `allDay` flag, and optionally a `description` and
a `location`. A timed event needs instants with a time zone offset; an all-day
event needs `yyyy-mm-dd` dates, and `end` must be later than `start`. It has no
attendee field: adding one emails another person, so inviting people is not
something it does.

**`--allow-writes=gcal` grants both write tools.** An operator who passed that,
or bare `--allow-writes`, gets `gcal_delete_event` automatically, with no further
step. `--allow-writes=gcal_create_event` is how to allow creating without allowing
deleting. That is a real choice, and the narrower flag is the one to use if a
model should be able to add events but never remove them.

`gcal_delete_event` takes an `id` and a `title`, and the `title` must match the
event's current title exactly. It is a safety confirmation, not a new title. The
event is read first (`GET`), and only then is a `DELETE` sent. A `404` on that
read is `invalid_input` naming the id; a title mismatch is `invalid_input` naming
both titles; neither sends a `DELETE`. The result's `title` is the event's own
title as read, not the caller's echo. It declares no `thirdPartyData`: it returns
the id and title of your own event and nothing about anyone else.

**The title is checked before the status, on purpose**
(`src/tools/delete-event.ts:125`, with the status check after it at `:139`).
The other order would let a mistyped id that lands on some unrelated cancelled
event answer `already_deleted` while the event the caller meant is untouched.
Nothing would be destroyed, but the caller would be told a job is done that never
started. The cost is the rare opposite case, a tombstone that kept no title,
which is refused rather than reported. Measured tombstones kept theirs.

**A deleted event is a tombstone, not gone.** It is invisible to
`gcal_list_events` but stays readable by id with `status: "cancelled"`. This
tool does not restore one, and does not send `sendUpdates`: this connector cannot
add attendees, so an event it created has none to notify. It only deletes from
`primary`.

All of the delete measurements, here and above, are from one account, one
calendar and one window.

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
