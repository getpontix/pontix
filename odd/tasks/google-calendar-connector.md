# google calendar connector

## Objective

A `@conduit/adapter-gcal` that reads the operator's own calendar and
writes events into it, so an assistant holding conduit's other connectors can
put what it finds there — starting with the padel matches Playtomic schedules
and never syncs anywhere.

## Problem

Two problems, and only the second one is about Google.

**The small one.** Playtomic knows when you play and tells no calendar. The app
has no export and no sync. `playtomic_list_upcoming_matches` already answers
what the matches are (`adapters/playtomic/src/tools/list-upcoming-matches.ts:16`,
`readOnly: true`), so half of this already works today. What is missing is
somewhere to put the answer.

**The real one.** Every connector in this project so far has been a way to
*read* one service. Twelve tools across four adapters, all `readOnly: true`.
That makes conduit a catalogue. The thing that makes it worth more than the sum
of its connectors is composition — `playtomic_list_upcoming_matches` and
`gcal_create_event` on the same table, with the model as the integration
layer — and composition needs somewhere to write.

This connector is the first one that writes. That is the point of it, not a
feature of it.

## Why

Because the composition is the product, and nothing in the repository has ever
tested that claim.

`docs/positioning.md` argues conduit is worth owning because a gateway cannot
parse a payload. True, and incomplete: a gateway also cannot give a model two
services that never heard of each other and let it join them in a sentence. No
sync engine, no scheduler, no stored mapping — the integration *is* the request.
Nobody has run that end to end here, because until now there was nothing to
write to.

It is also the first `official_api` connector in the project. Everything else is
`private_api` with guessed field names; Google publishes a schema. Half the
machinery this repo built for undocumented services — `verifiedAt`, candidate
key lists, `conduit capture` — means something different when the service
documents itself, and finding out what is part of the work.

## Scope

**In.**

- Per-module write permission, before the first write tool exists (T1).
- `calendar` added to `AdapterCategory` (T2).
- The connector: OAuth2 refresh-token exchange, no browser flow (T3).
- `gcal_list_events` — read (T4).
- `gcal_create_event` — **write**, the first in the project (T5).
- The documentation that stops contradicting the code (T6).

**Out, deliberately.**

- **The panel's OAuth button.** It is the right thing and it is not this slice.
  It needs the adapter to declare its OAuth shape as *data* — consent URL, token
  URL, scopes — because `packages/panel/src/modules.ts:99` forbids the panel
  from loading adapter code, and that is an `Adapter` interface change plus an
  `inspect` contract change plus a callback route. It also cannot be designed
  honestly until one OAuth connector exists to design it against. Recorded in
  full under *What comes after this*, so the reasoning is not lost.
- **Updating and deleting events.** Creating is the composition case. Changing
  and removing are a second write surface with a destructive failure mode, and
  nothing yet needs them.
- **Gmail, Drive, Sheets.** Same OAuth plumbing, different scopes, later. The
  point of doing Calendar first is that it is the one with a use case waiting.

## Constraints

- `sourceKind: "official_api"`. The first in the project. The README's opening
  sentence — *"services that never shipped an official API"* — stops being true
  of the whole catalogue the moment this lands, and T6 owns that.
- **The adapter id is `gcal`, not `google-calendar` and not `calendar`.** The id
  becomes the MCP tool prefix (`qualifiedToolName` is `${adapterId}_${toolName}`),
  and `google-calendar` would produce `google-calendar_create_event` — a hyphen
  and an underscore in one name, unlike every existing module. `calendar` was
  the other candidate and is worse for a different reason: ids in this project
  name the *service*, never its category (`mercadona`, not `supermarket`;
  `playtomic`, not `padel`), so `calendar` would be squatting the generic noun
  on Google's behalf and leave nothing for Outlook or Fastmail. `displayName` is
  "Google Calendar", which is the same split `duin` already uses for "My DuIN".
- `category: "calendar"`, a new member. `AdapterCategory`
  (`packages/core/src/adapter.ts:71`) is a closed set and its own comment says
  *"Add a member here before adding a connector that needs it."* Not `other`:
  `other` is the template's placeholder, and the house names things specifically
  (`supermarket`, not `retail`).
- **No `country`.** Google Calendar is not national. `Adapter.country`'s comment
  is explicit that absent is a real answer rather than a gap to fill.
- `private: true` in `package.json`, like every adapter that handles
  credentials. This one holds an OAuth client secret and a refresh token, which
  is a stronger reason than most.
- **conduit cannot ship an OAuth client.** The repository is public and
  AGPL-3.0-only; a `client_id`/`client_secret` committed here is not a secret.
  Every operator creates their own Google Cloud project. This is not a gap to
  close later — it is a property of self-hosting an OAuth integration, and the
  same reason `gcloud` and `rclone` make you do it.
- **Refresh tokens die in 7 days while the Cloud project is in Testing.**
  Verified 2026-11-08 against developer sources, *not* against Google's own
  documentation: an external app in Testing publishing status issues refresh
  tokens that expire after a week unless its scopes are a subset of
  name/email/profile. Calendar scopes are not. Moving to production reportedly
  stops the expiry but Calendar scopes are classified sensitive, which brings
  verification (3–5 business days per Google, 4–6 weeks per one vendor). The
  connector must therefore treat `invalid_grant` as an ordinary operator action,
  not a bug.
- Event attendees are other people's names and email addresses. Any tool that
  returns them declares `thirdPartyData` and stays unregistered without
  `--allow-third-party-data`, like
  `playtomic_list_match_players` (`adapters/playtomic/src/tools/list-match-players.ts:75`).
- `verifiedAt` stays unset until a real run against a real account **and** a
  scrubbed capture with the candidate lists collapsed. Both halves happened on
  2026-11-11 (see Progress), and `verifiedAt` is set to that date.

## Known gaps between core and this API

Verified against `packages/core/` on 2026-11-08.

| # | Gap | Needed here |
| --- | --- | --- |
| 1 | `allowWrites` is one global boolean (`packages/mcp-runtime/src/options.ts:63`, `tools.ts:52`) | **Core change required, and it is T1.** See below. |
| 2 | `CredentialSpec` fields are flat strings | **No change.** `clientId`, `clientSecret`, `refreshToken` are three ordinary fields. |
| 3 | `AuthFlow` has `login` + optional `renew` | **No change.** `login` is the refresh-token exchange; playtomic already does one (`adapters/playtomic/src/auth.ts:133`). There is no browser step at runtime. |
| 4 | `RequestOptions.method` is `"GET" \| "POST"` | **No change** for create. Update/delete would need `PATCH`/`DELETE`, and they are out of scope. |

### Why gap 1 is first, and not last

`registrable()` reads:

```ts
if (!tool.readOnly && options.allowWrites !== true) return false;
```

One flag, every module. Today that is harmless, because the project has zero
write tools and the flag is inert. The moment `gcal_create_event` exists and
a second write tool follows, `--allow-writes` turns on *both* — there is no way
to say "the model may touch my calendar and must never touch my shopping cart."

**And module granularity is already not enough.** The intended direction of this
project is composition across services, and the worked example is: read a
training plan, choose the food that matches it, put it in the supermarket
basket, leave the paying to a human. Adding to a basket and paying for it are
the *same module*. One is reversible and costs nothing if the model is wrong;
the other spends real money. A flag that cannot separate them forces the
operator to choose between granting both and granting neither.

So the set accepts a qualified tool name as well as a module id. It costs almost
nothing — tools are already namespaced through `qualifiedToolName` — and it is
the difference between a permission model that survives this project's own
roadmap and one that does not.

That is a limitation this feature's own premise creates. Composition means more
write surface, by design. And **this is the last cheap moment to fix it**: no
operator config depends on the current semantics, no documentation describes it
in use, and no tool has ever been gated by it. After this connector ships, it is
a breaking change.

So the first task is not the connector.

## Tasks

- [x] **T1 — write permission names what it opens.** `--allow-writes` becomes
      `--allow-writes` (all, as today) or `--allow-writes=<name>[,<name>]`, where
      a name is **either a module id or a qualified tool name**:
      `--allow-writes=gcal,mercadona_add_to_cart`. `registrable()`
      takes the module id and the qualified name and consults the set against
      both. Touches `packages/mcp-runtime/src/options.ts`, `tools.ts`,
      `packages/cli/src/index.ts` usage text, and whatever the panel renders
      about write tools.
      Bare `--allow-writes` must keep meaning exactly what it means today.
      A name matching no module and no tool must be reported, not ignored: a
      typo in this flag silently grants nothing, and silence is the wrong
      answer when the operator was trying to grant something.
      Route: delegated writer — 4+ non-trivial files across three packages.
      Decided along the way: `refusal()` became the primitive and `registrable()`
      a reading of it, because `tools.ts` needs to log *why* a tool is missing
      and could not do that without a second copy of the rule — which is the
      exact drift its own doc comment claimed did not exist. The two write
      refusals differ: never opened writes at all, versus opened some and not
      this one. Grants match by exact equality, never prefix, so
      `mercadona_add` cannot open `mercadona_add_to_cart`.
      An unmatched name warns at startup and does **not** abort: a name can be
      valid and belong to a module the panel disabled or one that failed to
      start, and refusing to boot would take the healthy connectors down with
      it. Bare `--allow-writes` mixed with `--allow-writes=x` throws, because
      either reading silently changes how much is granted.
      Proof: RED first — `mcp-runtime` 16 failed / 60 passed (`refusal` did not
      exist, `unmatchedWriteGrants is not a function`, grants opened nothing);
      `cli` could not even load `allow-writes.test.ts`. Then `pnpm test` green
      across 8 packages (mcp-runtime 60→76, cli 74→84, nothing else moved) and
      `pnpm typecheck` clean after `pnpm -r build`. Re-run independently before
      commit: cli 84/84.
      Review: RDD on, assessed **high** (`process_boundary`, `shell_process` in
      `packages/cli/src/index.ts`), consent **granted**, four lenses — risk,
      resilience, readability, reliability — **approved** with no corroborated
      blocking finding and no correction opened. Lineage
      `review-d9c917e503981a59`, acknowledged, authority burned. That boundary
      is the base for the next slice.
      Carried out of scope on purpose: `--allow-writes google-calendar` with a
      space still parses as "serve that module", not as a grant — `partition()`
      treats a non-dashed token as a module name. The `=` is required and USAGE
      says so, but it will catch someone.
- [x] **T2 — `calendar` joins `AdapterCategory`.** The enum, plus every consumer
      that enumerates it, plus `docs/architecture.md` if it lists the members.
      Route: inline — mechanical, already understood.
      Three places, not the whole repo: the enum
      (`packages/core/src/adapter.ts:71`) and the panel's label table, which
      names every member three times — the `Strings` interface and the English
      and Spanish tables (`packages/panel/src/web/i18n.ts`). **No document
      enumerates the categories**, so none needed touching;
      `docs/adapter-guide.md` only says a connector must set one.
      `categoryLabel` falls back to the raw slug for an unknown key, which is
      what made the RED legible rather than blank.
      Proof: RED first — `expected 'calendar' to be 'calendario'`, the fallback
      returning the slug because no label existed. Then `pnpm test` green across
      8 packages (519 tests) and `pnpm typecheck` clean in all 8.
      Placed before `other` in the enum: `other` is the catch-all and stays
      last.
      Review: assessed **medium** (`executable_change` in
      `packages/core/src/adapter.ts`), `review_due: false`, reason
      `under_budget` — 4 files, 31 lines. It stays pending inside this slice and
      is covered by the next review that reaches the budget, so the reviewed
      boundary stays at cdb2482.
- [x] **T2b — core can post a body it encoded itself.** Not in the original
      plan, and found while briefing T3: `packages/core/src/http.ts:204` ran
      every body through `JSON.stringify`, so the form-encoded token request
      Google requires would have gone out quoted. The fix already existed as
      `7dc2110` on `feat/duin-connector` — the same gap, hit there by a form
      login too — so it was cherry-picked rather than rewritten, without that
      branch's task document. One history for one change when the branches
      eventually meet.
      Route: inline — a cherry-pick, reviewed where it was written.
      Proof: `pnpm test` green, core 116 → 119 (the three string-body tests
      came with the commit).
      **This is the second thing the branch base cost.** `.gitignore` was the
      first. Both are general-purpose improvements that happen to live on a
      branch named after a connector, which is worth remembering before
      branching from a base older than `feat/duin-connector` again.
- [x] **T3 — scaffold the connector and sign in.** `package.json` (`private: true`),
      `index.ts`, `session.ts`, `auth.ts`, `shapes.ts`, `mappers.json`.
      `login` POSTs `grant_type=refresh_token` to `https://oauth2.googleapis.com/token`
      and returns an access token with its expiry, so `AuthSession` renews on
      schedule rather than on rejection. `invalid_grant` must surface as an
      operator action naming the 7-day expiry, because that is the failure every
      operator will actually hit.
      Route: delegated writer — 6 files, new auth shape.
      Healthcheck is `GET /calendars/primary/events?maxResults=1`, **not** the
      `calendarList` this document first suggested: `calendarList.list` is
      authorised only by the `calendar*` scopes, and a token carrying just
      `calendar.events` — the least scope that can create an event — would 403
      it and the module would refuse to start on a credential that works.
      `expires_in` missing, zero, negative or unreadable yields no `expiresAt`,
      so core falls back to recovering on rejection rather than trusting a
      number it could not read.
      No `baseUrl` credential, unlike mercadona and playtomic: three
      credentials was the contract, and the tests stub `fetch`.
      `shapes.ts` was deliberately not created — with no tools there is nothing
      for it to promise, and an empty file is filler. T4 creates it, along with
      the manifest test the template carries (it asserts a non-empty tools
      directory and would fail here).
      Proof: RED first — all three test files written before any source, giving
      `Test Files 3 failed (3)` with `Failed to load url ./auth.js`. That is a
      load-failure RED rather than an assertion RED, so it was backed by a
      mutation: deleting the line that records the refusal failed exactly one
      test, and restoring it went green. Then `pnpm -r build` clean across 9
      packages, `pnpm test` 551 passing with gcal at 29, `pnpm typecheck` clean
      in all 9, and `conduit inspect` listing `gcal` with
      `sourceKind: "official_api"`, `category: "calendar"`, three credentials,
      no `country` and `"tools": []`.
      An empty `tools` array is tolerated end to end: `inspect` prints it, and
      `buildServer` was run against the built adapter with `fetch` stubbed —
      the module started, the healthcheck ran and a server was returned.
      `pnpm-lock.yaml` moves with this commit; registering a workspace package
      cannot avoid it.
      **Carries two workarounds over core defects, removed in T3b.**
- [x] **T3b — core learns what gcal had to work around.** Not in the original
      plan. T3 shipped two workarounds, both over real core defects, and both
      would be copied into the next OAuth connector — which is how a workaround
      becomes architecture.
      1. **`ConduitError` carries no HTTP status**, so the adapter recognises a
         refused refresh token by matching core's prose
         (`/ responded 400 for /` on `error.message`,
         `adapters/gcal/src/auth.ts:60`). An auth path that greps an error
         message is one reworded sentence from silently never firing. Core
         builds that error at `packages/core/src/http.ts:142` and already has
         the status in hand.
      2. **`AuthSession` discards a flow's own `auth_required` message**,
         replacing it with "The service rejected the credentials for …" and
         keeping the original only as `cause`, which nothing renders. The
         7-day explanation survives only because `GcalAuthSession`
         (`adapters/gcal/src/auth.ts:154`) subclasses `AuthSession` and
         re-throws on every call.
      Both fixes delete adapter code rather than add any.
      Route: delegated writer — core plus the adapter, 5 non-trivial files.
      The field is `upstreamStatus`, not `status`: it names the status an
      upstream answered with, sits beside `upstream_unavailable` and
      `upstream_changed`, and cannot be read as an operation's own status. It
      is also set on the 401/403 `auth_failed` error, which this task did not
      ask for — a field present on some upstream errors and absent on others is
      a trap. The "no response at all" path leaves it unset, pinned by a test.
      Only a `ConduitError` with code `auth_required` keeps its own message;
      `auth_failed` from a bare 401 still gets core's generic sentence, because
      an `HttpClient` that saw a 401 knows nothing about why.
      Proof: RED first — core 5 failed / 121 passed. Defect 1 as four missing
      `upstreamStatus` assertions across 400, 404, 429 and 401; defect 2 as
      `received ConduitError: The service rejected the cr…` where
      `"Your refresh token is a week old; replace it."` was expected. Two
      characterization tests passed immediately on purpose, pinning the
      behaviour that must NOT change. Then `pnpm -r build` clean, `pnpm test`
      558 passing with core 119 → 126 and every other package unmoved, and
      `pnpm typecheck` clean.
      Net in `adapters/gcal/`: **9 insertions, 74 deletions.** The subclass and
      its comment are gone and `session.ts` builds a plain `AuthSession` again.
      **Merge hazard, recorded rather than fixed here.**
      `adapters/duin/src/auth.ts:51` raises its own `auth_required` —
      `No "<field>" credential for duin.` — so once that branch meets this one
      duin's message survives where core's generic one used to replace it. That
      is an improvement there (the credential is missing, not rejected, and the
      generic sentence says the wrong thing), but no test on this branch covers
      it, because duin is not on this branch.
- [x] **T4 — `gcal_list_events`.** A time window in, the operator's own
      events out. Attendees are **not** in the default shape; if they are
      returned at all it is behind `thirdPartyData`.
      Route: delegated writer — tool plus shape plus fixtures.
      **Attendees are not behind `thirdPartyData` — they are simply absent, and
      the flag is not declared.** A tool that declares `thirdPartyData` is left
      unregistered unless the operator opts in, so declaring it would cost every
      operator the default experience in exchange for fields nobody asked for.
      `attendees`, `organizer`, `creator`, `conferenceData` and `hangoutLink`
      are out of the shape, out of the mapper, and the fixture carries all five
      precisely so a test can prove none of them reaches a result. If attendees
      are ever wanted they are a separate tool that declares what it returns.
      A title can still name people — "1:1 with María" — and that is unavoidable
      and is the operator's own calendar; a structured identity is not.
      Three Google facts were read from the reference rather than assumed, and
      two of them are the kind a model invents wrong. `timeMin` bounds an
      event's **end** and `timeMax` its **start**, both exclusive, so the window
      selects events that **overlap** it rather than events that start inside
      it — said plainly in the tool description. And `orderBy=startTime` is
      legal only with `singleEvents=true`; both are fixed, not inputs, because
      two flags that must agree are a way to build an invalid request.
      An all-day event's `end.date` is exclusive — the day after the last day.
      Google's own example implies it and the reference never states it, so it
      is passed on **unchanged** and named in the description rather than
      silently normalised. Confirming it was a live-run item; the write side was
      confirmed on 2026-11-11 (see Progress).
      Route decisions the brief did not make, all kept: a window is validated
      with a regex plus a real-calendar-day check, because `Date.parse` reads
      `2026-02-30` as 2 March and would have shifted the window instead of
      refusing it; instants are re-serialised with `toISOString()` because RFC
      3339 wants seconds and a model writes `09:00`; `from < to` is enforced in
      `execute` as `invalid_input` rather than as a zod refine, since "now" is a
      call-time default and `registerTool` takes the schema directly, so a
      `ZodEffects` there was a risk not worth taking; `start` and `end` are read
      as `text` with an `or` fallback from `dateTime` to `date`, because the
      `instant` coercion would mislabel a zoneless value as UTC. The tool
      description also tells the model that titles and descriptions are written
      by other people and are data, not instructions.
      No `cacheTtlMs`: T5 creates events, and a cache would make a just-created
      event invisible to the next question.
      Proof: RED first — `shapes.test.ts` and `tools/list-events.test.ts`
      failing to load (`Failed to load url ./shapes.js`), plus a real assertion
      failure in `tools.test.ts` (`expected 0 to be greater than 0`, the
      manifest test the template carries, which gcal had no tools to satisfy).
      The load failures were backed by three mutations on the finished code,
      each restored: dropping `orderBy` failed one test, loosening `from >= to`
      to `from > to` failed another, misspelling `recurringEventId` failed a
      third. Then `pnpm -r build` clean across 9 packages, `pnpm typecheck`
      clean, `pnpm test` **677 passing** with gcal 34 → 69 and every other
      package unmoved, and `node packages/cli/dist/index.js inspect` listing
      `gcal_list_events` as `readOnly: true`. Spot-checked independently:
      gcal 69/69.
      ~640 lines including tests and fixtures, over the ~400 planning
      heuristic. Not split: the tool, the shape it promises, the mapper it
      reads through and the fixture that proves the omissions are one coherent
      behaviour, and splitting them would ship a shape nothing returns.
      **Live-run checklist, recorded in `src/__fixtures__/README.md` too:**
      whether an empty window returns `items: []` or omits `items` entirely;
      whether an all-day `end.date` really is exclusive; whether `status` ever
      comes back `cancelled` (it should not — `showDeleted` defaults false);
      and whether `dateTime` always carries an offset.
      **The empty-window one is the dangerous one.**
      `packages/core/src/mapper.ts:350` throws `upstream_changed` when a page
      mapper's rows key is not an array, so if Google omits `items` for an empty
      calendar then the most ordinary question a new operator asks — a quiet
      week — answers "the upstream changed". If that turns out to be real the
      fix belongs in **core**, as an explicit rule that an absent rows key is an
      empty page, and not as a workaround in this adapter: T3b is the record of
      what happens when a workaround gets copied into the next connector.
      Review: assessed **medium** (`configuration_change` in
      `adapters/gcal/mappers.json`), consent **granted**, one reliability lens,
      **approved** with two advisory findings and no correction opened. Lineage
      `review-16e2b21c4ab6e436`, acknowledged, authority burned. That boundary
      is the base for T5.
      **One finding is wrong, and verified wrong.**
      `R3-fakecli-createhash-import-unproved` claimed `fakeCli` calls
      `createHash` with no import for it, so every override test would throw a
      `ReferenceError`. `packages/panel/src/server.test.ts:2` imports it, and
      line 1037 already used it before this slice; panel is 231/231. The lens
      saw only the diff, where the import is unchanged and therefore invisible,
      and it said so itself — `evidence_class: inferential`, causal disposition
      `unknown`. A reviewer that flags what it cannot see is behaving correctly;
      the parent checking before acting is the other half of that.
      The second, `R3-reload-on-return-relocation-untested`, restates the
      boundary already recorded for `main.ts` and needs nothing new.
      The lens also confirmed independently what the omission tests prove: the
      five third-party fields are checked twice, once as an exact key-set
      against the fixture and once by the shape strip test.
- [x] **T5 — `gcal_create_event`.** `readOnly: false`. The first write tool
      in the project, so it is also the first real exercise of T1.
      Route: delegated writer.
      **The gate was finally run against a real write tool, and it holds.**
      T1 was built to refuse a tool that did not exist yet; with the built
      adapter and `refusal()` from `packages/mcp-runtime/dist/options.js`, bare
      `conduit serve` registers `gcal_list_events` alone,
      `--allow-writes`, `--allow-writes=gcal` and
      `--allow-writes=gcal_create_event` each register both, and
      `--allow-writes=mercadona` registers only the reader. The two refusals
      differ as T1 promised: `{ gate: "writes", granted: "nothing" }` with no
      flag, `granted: "other"` when writes were opened elsewhere. Acceptance
      criteria 1 to 4, proved rather than assumed.
      Google facts read from the `events.insert` reference rather than assumed:
      **only `start` and `end` are required** — not even a title — and
      `summary`, `description` and `location` are all optional; `timeZone` is
      required **only for a recurring event**, so this tool sends none and
      leans on the offset its input already demands; `end` is the exclusive end
      and `start` the inclusive start; the success body is an Event resource,
      which is why the existing `event` mapper and shape read it unchanged and
      no mapper entry was added.
      No query parameters are sent at all. `sendUpdates`,
      `conferenceDataVersion`, `supportsAttachments`, `maxAttendees` and
      `eventLabelVersion` are every one of them defaults, and three only matter
      for features this tool deliberately lacks.
      **No attendees, and the stance is stronger here than in T4.** Returning
      somebody's name is a disclosure; adding them as a guest emails them. So
      there is no attendee, guest or conferencing field, `thirdPartyData` stays
      undeclared, and a test asserts the input schema has exactly six keys so
      one cannot appear unnoticed.
      **The all-day `end` goes out exclusive and unadjusted**, exactly as
      `gcal_list_events` reports it. Two reasons, both in the code: a connector
      must not read one convention and write another, and the exclusivity is
      documented-but-unconfirmed — Google's example implies it, the reference
      never states it — so arithmetic built on that premise would be worse than
      passing the value through. The description says so to the model with the
      14th/15th/16th example, and the refusal for a same-day all-day event
      names the earliest valid `end` instead of just refusing.
      Input is a flat object with an `allDay` flag rather than a union: MCP
      wants an object at the top and T4 already left a top-level `ZodEffects`
      alone, so no field can see `allDay` while it is parsed and the two kinds
      of value are told apart in `execute` as `invalid_input`.
      `INSTANT` and `isRealInstant` moved out of `list-events.ts` into
      `adapters/gcal/src/instant.ts` — **not** `tools/instant.ts`, because
      `tools.test.ts` reads every non-test file in that directory as a tool and
      a helper there would have failed the filename-parity check. `isRealDate`
      joins them for the all-day path, over the same trap: `2026-02-30` must be
      refused, not read as 2 March.
      Proof: RED first, the weak kind — `Failed to load url ./create-event.js`,
      1 test file failed with 0 tests — so it was backed by **five mutations**
      on the finished code, each restored: adding a day to the all-day `end`
      failed 2 tests, loosening `end <= start` to `end < start` failed 3,
      sending `description: null` instead of omitting the key failed 3,
      disabling the kind check failed 6, and `readOnly: true` failed exactly 1.
      Then `pnpm -r build` clean, `pnpm typecheck` clean, `pnpm test`
      **707 passing** with gcal 69 → 99 and every other package unmoved, and
      `conduit inspect` reporting `gcal_create_event` with `readOnly: false`.
      Re-run independently by the parent: 707 across 9 packages, the per-package
      counts unchanged except gcal.
      ~600 authored lines, over the ~400 heuristic; about half is the 30-test
      suite and the fixture, and neither was trimmed to fit a planning number.
      **Live-run items added to `src/__fixtures__/README.md`:** whether an
      all-day `end.date` sent as the day after the last day is echoed back as
      exactly that, so the write side is exclusive too; what the insert response
      carries that a list item does not, since Google fills in `creator` and
      `organizer` and a calendar's defaults may add a `hangoutLink` or
      `conferenceData` the request never asked for; whether a `dateTime` sent in
      UTC comes back with that offset or the calendar's own; and whether
      `calendar.events` is really enough scope to insert.
      Review: assessed **medium** (`configuration_change` in
      `adapters/gcal/src/__fixtures__/event-insert.hypothesis.json`), consent
      **granted**, one reliability lens, **approved** with three advisory
      findings and no correction opened. Lineage `review-9ec6b814cacf31f6`,
      acknowledged, authority burned. That boundary is the base for T6.
      Two of the three were real and are fixed in the commit after this one.
      `R3-whitespace-title-accepted`: `min(1)` let `"   "` through, which is
      untitled with extra steps — the exact accident the required title exists
      to refuse. It is now refused rather than trimmed, because nothing else in
      this tool rewrites what it was given and a value quietly changed on the
      way through is harder to notice than one that was never accepted.
      `R3-daycheck-month-guard-unproved` was the better find: the month
      comparison in `dayExists` was correct and **nothing pinned it**. Every
      existing invalid case was already caught by the day comparison, so the
      month check could have been deleted with the suite still green — and
      `isRealDate` never reaches `Date.parse`, so a 13th month would have been
      posted to Google, with `Date.parse` returning `NaN` so the ordering check
      waved it through as well. A characterization test now pins it, proved by
      deleting the guard and watching exactly that test fail.
      **The third finding sent me to core, and core is wrong.**
      `R3-insert-not-idempotent-on-retry` could not see `packages/core` and said
      so (`evidence_class: inferential`, causal disposition `unknown`): it asked
      whether a POST is retried. It is. `packages/core/src/http.ts:131-160`
      retries on 429, 500, 502, 503 and 504 and on any thrown error, for every
      method, twice. Proved against the built client with a stubbed `fetch`
      returning 503: **three POSTs leave for one tool call.** A 503 from Google
      after the event was already created means three events in the operator's
      calendar. This was inert while every tool in the project was `readOnly`;
      T5 is the commit that makes it real. The fix belongs in core, not here —
      see the open item below.
- [x] **T6 — the documentation stops disagreeing with the code.** The README's
      opening claim, `docs/connectors.md`'s inventory, the architecture page's
      category list, and `--allow-writes` wherever it is described.
      Route: delegated writer — 3+ documents.
      The scale of the drift was the finding: `rg -c "gcal|Google Calendar"`
      outside `odd/` matched **only the adapter's own two READMEs**. Six
      documents now say what the code does — README, `docs/connectors.md`,
      `docs/legal.md`, `docs/architecture.md`, `docs/positioning.md` and the
      adapter README, which documents `outcome_unknown` and, more usefully,
      what to *do* about it: do not resend, list the window and look.
      The opening claim was not deleted, which would have thrown away what the
      project is. It is now "for your own accounts — mostly on services that
      never shipped an official API", and the reason Google belongs here is
      stated rather than apologised for: composition across services, which is
      the whole point of a catalogue.
      `docs/connectors.md` draws a line worth keeping: Google publishes a
      schema, so these names are not guesses the way Mercadona's are — and they
      are unconfirmed all the same, because nothing has met a real response.
      Two kinds of not-knowing, named separately.
      **Found while verifying, and fixed here:** the `--allow-writes` help text
      and its error message both offered examples of modules and tools that do
      not exist — `google-calendar` (the real id is `gcal`, which this
      feature's own Constraints section exists to pin down) and
      `mercadona_add_to_cart` (mercadona has `list_orders` and `get_customer`,
      both reads). An operator copying either was answered with "a name that
      matches nothing installed". Both now name real things, and a comment says
      why that matters. `packages/cli/src/index.ts` and
      `packages/cli/src/allow-writes.ts`.
      Left alone on purpose: `docs/adapter-guide.md`'s "Start with `readOnly:
      true`. Always." and its checklist item. They are advice about where a new
      connector *starts*, and gcal did start there — T4 read, T5 wrote. Nothing
      to reconcile.
      `pnpm -r build` clean, `pnpm typecheck` clean, `pnpm test` **733
      passing**, unchanged — documentation plus two strings.
      Review: assessed **high** (`process_boundary`, signal `shell_process`,
      `packages/cli/src/index.ts`), 11 paths, 351 lines, consent **granted**,
      four lenses, **approved**. Lineage `review-161ac36a5544ee55`, authority
      burned. Risk and resilience both returned no findings. Three advisory,
      two of them acted on immediately and recorded here rather than deferred,
      because both were defects in text shipped minutes earlier:
      - The adapter README said "a 5xx produces `outcome_unknown`", which was
        **wrong in both directions** — too broad, since 501 and 505 are not in
        `RETRYABLE_STATUS` and read as `upstream_unavailable`; and incomplete,
        since a thrown failure produces it too. An operator meeting a timeout,
        which is the likeliest case, would not have matched their symptom to
        the section written for them. Rewritten to name both sources.
      - A test comment said "the `catch` below" after being carried over from
        the production file, where there is a catch below. In the test file
        there is not. It now names `#sendWithRetries`.
      The third, `R3-001`, was checked and **not** acted on. The lens worried
      that rethrowing every `ConduitError` is only safe if nothing in the `try`
      raises one for a transient cause, and that no test pins a thrown failure
      on a GET as still retrying. Both halves were verified: `#send` runs an
      `AbortController` and `fetch` and nothing else, and
      `packages/core/src/http.test.ts:478` *does* pin it — two sends, then a
      200. The lens reads only the candidate diff, and that test predates it.
      A finding that cannot see the whole file is still worth checking rather
      than waving off; this one survived the check.

**T7 to T10 run before T4, T5 and T6.** The operator asked for the browser
sign-in first, and the ordering is not arbitrary: a refresh token obtained by
hand expires in seven days, so every day T4 and T5 are tested by hand is a day
somebody re-fights the OAuth playground. The ids stay as written — they are
stable handles, not a running order.

- [x] **T7 — an adapter declares its OAuth as data.** A new optional `oauth`
      on `Adapter`: authorization URL, token URL, scopes, which credential
      field holds the client id, which holds the secret, which receives the
      refresh token, and a map of extra authorization parameters. `gcal`
      declares it. **No flow code in core** — this task only adds the
      declaration and the type, so nothing can run it yet.
      Route: delegated writer — `packages/core/src/adapter.ts`, the gcal
      manifest, and tests for both.
- [x] **T8 — `conduit inspect` carries the declaration.** `describeModule`
      emits `oauth` when present, following the existing
      `...(x === undefined ? {} : { x })` convention. The panel's
      `InspectOutput` and `PanelModule` gain it and `listModules` passes it
      through. The declaration holds **no secret** — URLs, scopes and field
      names only — which is what makes it safe to cross this boundary at all.
      Route: delegated writer — `packages/cli/src/index.ts`,
      `packages/panel/src/modules.ts`, two test files.
- [x] **T9 — the panel runs the flow.** Authorization code + PKCE (S256),
      loopback redirect on the panel's own port, the refresh token written
      straight into `SecretStore`. Two routes:
      `POST /api/modules/:id/oauth/start` (behind the session gate and the
      CSRF header) mints `state` and `code_verifier`, builds the URL and
      returns it; `GET /oauth/callback` takes the code back, exchanges it and
      stores the result. The panel **still never loads adapter code** — it
      works entirely from the declaration T8 handed it.
      Route: delegated writer — a new `oauth.ts` plus `server.ts` and tests.
- [x] **T10 — the button.** `credentials()` renders a connect button when the
      module declares `oauth` and the store is open; `main.ts` wires it;
      `api.ts` posts to the start route; `i18n.ts` carries the wording in both
      locales, phrased from the module's own `displayName` so it is not
      Google-specific.
      Route: delegated writer — four web files plus tests.

### What T9 has to get right, and why

Three decisions are load-bearing enough to write down before anybody codes
them. All three were checked against Google's own installed-app documentation
(`developers.google.com/identity/protocols/oauth2/native-app`) rather than
assumed.

**The callback route cannot be authenticated.** The panel's session cookie is
`SameSite=Strict` (`packages/panel/src/server.ts:193-201`), and the redirect
back from Google is a cross-site top-level navigation, so the browser will not
send that cookie. A callback that checks the session would reject every real
sign-in. Its security is the `state` parameter instead, which is what `state`
is for in a loopback flow: high entropy, single use, short lived, bound to one
module id, and discarded the moment it is redeemed. Anything weaker is a route
that writes a credential for whoever guesses a string.

**The bound port is plumbed, not sniffed.** `redirect_uri` must be byte-identical
in the authorization request and the token exchange, and `handle()` does not
know the port it answered on — only `listen()` does
(`packages/panel/src/server.ts:76-87`). Reading it off the `Host` header would
work and would also let a header decide where a credential flow points. The
real bound address is carried from `listen()` into the handler, and the routes
answer 503 before it exists.

**Provider quirks stay in the declaration.** The panel implements RFC 6749
authorization code plus PKCE and nothing else; `prompt=consent` and anything
like it arrives through the adapter's `extraAuthorizationParams`. That is what
keeps this route reusable for Gmail, Drive, Strava, Notion or Spotify instead
of becoming a Google feature that happens to live in the panel.

Verified from that documentation: the endpoints are
`https://accounts.google.com/o/oauth2/v2/auth` and
`https://oauth2.googleapis.com/token`; a Desktop client may redirect to
`http://127.0.0.1:<any free port>`; PKCE with `S256` is called for explicitly;
`client_secret` is **optional** on the exchange because "desktop apps are public
clients and cannot keep secrets confidential"; and a refresh token is always
returned for installed applications, so `access_type=offline` is not needed.

## Authorized scope

Everything under **Tasks**. Writing into the operator's real Google Calendar is
authorized as the purpose of the feature. Creating a Google Cloud project,
obtaining the OAuth client and pasting the client id and secret are the
operator's to do and are not automated here. Producing the refresh token
**is** automated, from T7 on: that is the one step of the seven a button can
remove, and the only one that recurs weekly.

## Acceptance criteria

1. `conduit serve` with no flags registers `gcal_list_events` and **not**
   `gcal_create_event`.
2. `conduit serve --allow-writes=gcal` registers both.
3. `conduit serve --allow-writes=gcal_create_event` registers both — a
   qualified tool name grants exactly that tool.
4. `conduit serve --allow-writes` still registers every write tool, unchanged.
5. `conduit serve --allow-writes=nonsense` reports that nothing matched rather
   than starting quietly with no write tools.
6. A bad or expired refresh token produces `auth_required` naming what the
   operator must do, not a retry loop.
7. `conduit inspect` reports the module with `category: "calendar"` and
   `sourceKind: "official_api"`.
8. An assistant given both modules can answer "put my upcoming padel matches in
   my calendar" with no code written for that pairing.
9. The panel shows a connect button for `gcal` and none for `mercadona`,
   decided entirely by the declaration `conduit inspect` reports.
10. Completing the browser flow leaves a usable refresh token in the store, and
    `conduit check gcal` passes afterwards with no environment variable set.
11. A callback carrying an unknown, reused or expired `state` writes nothing
    and says so.

## Checks

TDD on, inherited from this repository's practice (`odd/tasks/duin-connector.md`
records RED-first proof per task). Runner: `pnpm test` (vitest 2.1, 8 packages).
Per task: `pnpm test`, then `pnpm typecheck`.

Two things found while running them for T1, recorded so nobody re-discovers them:

- **`pnpm lint` does nothing.** It exits 0 reporting *"None of the selected
  packages has a lint script"*. No package defines one and there is no eslint,
  biome or prettier configuration at the root. Treating its exit code as a
  passing check is a lie, so it is dropped from this list rather than kept as
  decoration. Whether this project wants a linter is a separate question and
  not this feature's to answer.
- **`pnpm typecheck` needs `pnpm -r build` first** after a change to a package
  another one imports. `cli` typechecks against `mcp-runtime`'s emitted `.d.ts`,
  and `dist/` is gitignored, so a stale build fails a correct change.

## Delivery

Forecast ~1400–1600 authored changed lines across ten tasks, which is over the
~400-line slice budget. The first six were forecast at ~800–900; T7 to T10 add
roughly another 600, most of it in T9 and its tests. **No chain strategy applies: the repository has no git
remote**, so there are no pull requests to slice into. Each task closes with one
work-unit commit on `feat/google-calendar-connector`, and merging is the
operator's decision as always.

Branched from `feat/adapter-directory-discovery` (99539f9) rather than
`feat/duin-connector`, which is stacked on it with 14 further commits of
unrelated, unmerged work. Discovery is needed — without 8bc8a64 a new adapter in
the checkout is not found without installing it — and duin is not.

## Closed by T5e, after being found four times

**Core retried a GET that was refused outright.** Found by the operator earlier
on this branch, by the T5b writer, by the T5c readability lens, and once more
by the parent probing to check that lens. A non-retryable status like 400 or
404 was turned into a `ConduitError` **inside** the `try` block of
`#sendWithRetries`, and the `catch` could not tell that decision from a dropped
connection, so it looped. Measured, not argued: a GET answered 404 was sent
**three** times, and so was a 400.

It endangered nothing — it wasted two requests and was exactly the impoliteness
`readRetryAfter`'s own comment says this project does not want. The operator
chose to close it here rather than in its own slice.

## Closed by T5b

**Core retried a POST.** `#sendWithRetries` has no notion of an idempotent
method: a 5xx, a 429 or a thrown network error re-sends whatever it was given,
`maxRetries` defaults to 2, and the single re-authentication on a 401 re-sends
it again. Proved, not inferred — a stubbed `fetch` answering 503 receives three
POSTs for one `gcal_create_event` call.

Harmless for the twelve read tools that came before, and a duplicate event the
moment a write tool exists. Found by the T5 reliability lens, which could not
see core and flagged the question rather than assuming the answer.

The honest fix is in core: a request that is not idempotent is not retried. The
first reading of this also claimed `request()`'s re-authentication needed the
same rule, and that was wrong — a 401 or 403 means the credentials were refused,
so the request was never processed. T5b below left that path alone and added a
test naming why. A client-generated event id is the Google-specific belt —
`events.insert` accepts one and answers a duplicate with 409 — but it only
covers this one connector, and the next write tool in another adapter would copy
the workaround. T3b is the record of what that costs.

Fixed in T5b below.

- [x] **T5b — core stops repeating a request that writes.** Not in the original
      plan. Found by the T5 reliability lens, which could not see `packages/core`
      and asked the question instead of assuming the answer.
      Route: delegated writer — core plus three adapter auth files.
      `RequestOptions` gains `safeToRepeat`, named for the question a
      contributor can actually answer — "if we cannot tell whether the first
      send arrived, is sending it again harmless?" — rather than `idempotent`,
      which asks whether the effect is the same, and an effect can be the same
      while the repeat still costs a second notification.
      The default is keyed by method in a `Record<HttpMethod, boolean>`, so
      adding `PUT`, `DELETE` or `PATCH` to the union **fails to compile** until
      somebody decides what repeating one means. A fallback would have answered
      for it silently, and a wrong `true` duplicates a write.
      **A 429 is still retried whatever the method**, and it is the only
      exception: a 429 is the upstream saying it did not process the request, so
      a second send duplicates nothing, and the rate limiting this project is
      built around depends on it. Every other retryable status, and every thrown
      timeout, can arrive after the upstream already acted.
      **The re-authentication in `request()` was deliberately left alone**, and
      now has a test naming why: a 401 or 403 means the credentials were
      refused, so the request was never processed and re-sending it with a fresh
      token duplicates nothing. The parent had first said it needed the same
      rule and was wrong.
      `safeToRepeat: true` on the gcal refresh-token grant, the mercadona login
      and the playtomic login — each only mints a token, which is not a resource
      in the operator's account. **Playtomic's renewal was left `false` out of
      doubt**, and that is the right answer: the file's own comment at
      `adapters/playtomic/src/auth.ts:146` records that the service rotates the
      refresh token *only sometimes*, so a repeat after a lost response could
      present one already retired. The cost is that a transient failure on
      renewal is no longer retried; the alternative was guessing about somebody
      else's token rotation.
      Proof: assertion RED, not a load failure — 6 of 140 failing with
      `expected "spy" to be called 1 times, but got 3 times`. Backed by three
      mutations, each restored: dropping `|| !safeToRepeat` from the catch failed
      6 tests, dropping the 429 exception failed 2, and flipping `POST` to `true`
      failed 5 plus the gcal regression test once core was rebuilt.
      Then `pnpm -r build` clean, `pnpm typecheck` clean, `pnpm test` **724
      passing** with core 126 → 140 and gcal 101 → 102, nothing else moved.
      Re-run independently by the parent, and probed against the built client:
      POST 503 now sends **once** (it sent three), POST 429 still sends three,
      GET 503 still sends three, `safeToRepeat: true` on a POST restores three.
      The regression test lives in `create-event.test.ts` and goes through the
      real `createSession` with a stubbed `fetch`, because a stubbed
      `requestJson` cannot count sends — the defect is in the layer below it.
      Review: assessed **high** (`hot_path`, signal `auth`,
      `adapters/gcal/src/auth.ts`), 8 paths, 371 lines, consent **granted**,
      four lenses, **approved** with no blocker and six advisory findings.
      Lineage `review-721892e92141c243`, authority burned. The findings are
      recorded below rather than folded in silently, because an approved receipt
      does not reopen and they are separate work.

## What the T5b review found, and what it did not

Approved with **zero blocking findings**. The risk lens returned none at all,
and said why in the only way that matters here: the base retry loop already
re-sent every request including the password logins, so marking them
`safeToRepeat: true` changes nothing about credential re-transmission — it
preserves behaviour rather than widening it. The change only ever *reduces* the
number of sends that carry a credential or a body.

Six advisory findings, none of which reopens anything:

**The sharp one. `upstream_unavailable` now means two different things.** A POST
that stops after one send still fails with the code that says "the upstream did
not act" — but after a 503 the outcome is genuinely *unknown*, which is the
whole reason the retry was removed. A caller that cannot tell "not created"
from "maybe created" will call `gcal_create_event` again, and the duplicate this
task existed to prevent reappears one layer up. The fix is a decision, not an
edit: either an outcome-unknown signal on the error, or the client-generated
event id that makes a repeat answer 409. **Closed by T5c.**

**The doc contradicted itself**, and that was the parent's own error of record:
the "Closed by T5b" paragraph still carried the first, wrong claim that
`request()`'s re-authentication needed the same rule, two screens above the T5b
entry saying it did not. Corrected above.

**`|| !safeToRepeat` in the catch does two jobs and says so nowhere.** It stops
thrown network errors, and it is also the only thing stopping a POST from
looping on the `ConduitError` the `try` block throws for a non-retryable status.
A reader would take it for the first alone, and tidying it would bring the
400/404 re-send back. One line at the catch would name it. **Closed by T5c.**

**A POST answered 400 is sent once, and nothing pins it.** Deterministic, not
inferred — every new POST test uses a retryable status, a thrown fetch or a 401.
The parent measured the behaviour against the built client; the suite does not.
A one-line `it` closes it. **Closed by T5c.**

**Two cheap ones.** Playtomic's renewal relies on the method default for its
`false` rather than stating it, so a later change to that default could flip a
decision its comment calls deliberate. And the title test repeats the schema
comment's reasoning almost word for word, which is two copies that will drift.
**Both closed by T5c.**

- [x] **T5c — a write that was not repeated says so.** Not in the original plan.
      Every item is a T5b review finding; nothing here was invented.
      Route: delegated writer — core plus two adapter files.
      `ConduitErrorCode` gains **`outcome_unknown`**, because the taxonomy's own
      reason for existing is that each code demands a different reaction, and
      this one forbids the obvious reaction: do not send it again, go and look.
      It had to be a code rather than a flag, which is a fact about this
      codebase and not a preference — `packages/mcp-runtime/src/tools.ts:191`
      hands the model `[${code}] ${message}`, so the code is what the caller
      actually reads. A boolean on `ConduitError` would never have arrived.
      **Where it is thrown is the whole task**, and each boundary has a test: a
      retryable status we refused to repeat, and a thrown network error that
      stopped on the first attempt. Not a 400 or 404 — the upstream answered and
      refused, so the outcome is *known*. Not a 429 — the upstream is saying it
      did not process the request. Not a 401 or 403. Not a request declared
      `safeToRepeat` that merely exhausted its retries. A code that fires too
      often is worse than no code: it sends the caller to look at state it
      already knows.
      **A 500 is a deliberate over-approximation.** It can be a clean failure
      before the upstream did anything, and we cannot tell, so it reads as
      unknown. The two mistakes are not symmetric: over-approximating costs one
      unnecessary read, and under-approximating costs a duplicate event.
      The rejected alternative was the client-generated event id. It fails here
      for a structural reason, not a stylistic one: an MCP tool call carries no
      state, so a model calling `gcal_create_event` again would get a **new**
      id and the 409 would never happen. Deriving the id from the input would
      make two legitimately identical events impossible; exposing it in the
      schema hands the problem to the model. T3b already records what that
      workaround costs.
      Also closed: the `catch`'s `|| !safeToRepeat` now names both of its jobs,
      playtomic's renewal states `safeToRepeat: false` instead of inheriting it,
      and the title rationale lives in one place.
      Proof: assertion RED, not a load failure — 5 of 45 in `http.test.ts` with
      `expected ... Upstream responded 500 ... to match object { code:
      'outcome_unknown' }`. Three existing assertions encoded the intent the
      review overturned and were rewritten rather than worked around, including
      the gcal end-to-end one, which is what proves the signal reaches a real
      write tool.
      Then `pnpm -r build` clean, `pnpm typecheck` clean, `pnpm test` **731
      passing**, core 140 → 147. Re-run independently by the parent, and the new
      guard mutated to prove it is load-bearing: deleting
      `RETRYABLE_STATUS.has(response.status) &&` fails exactly the two tests that
      should fail, the POST 400 and the POST 404. Restored.
      Review: assessed **high** (`hot_path`, signal `auth`,
      `adapters/playtomic/src/auth.ts`), 6 paths, 228 lines, consent
      **granted**, four lenses, **approved** with no blocker and six advisory
      findings. Lineage `review-cec3dfe0671ed5f1`, authority burned. The risk
      lens again returned none, noting that the new message carries only the
      status and the path — nothing that was not already in the old one.

- [x] **T5d — the comment that was wrong about the code it explained.** Route:
      inline, two files, mechanical.
      The readability lens caught the parent writing a false comment in T5c.
      It said `!safeToRepeat` is "the only thing stopping a request from looping
      on the `ConduitError` the `try` throws for a non-retryable status" and
      that dropping it "would send a 400 or 404 again" — which reads as though
      that re-send does not happen today. For a request that is **safe** to
      repeat, it does. Proved against the built client rather than argued:
      `GET 404 -> 3 sends`, `GET 400 -> 3 sends`, against `POST 400 -> 1 send`.
      That is the open GET defect recorded above, and the comment now names it
      instead of implying it was closed. A comment that is wrong about the
      control flow it explains is worse than no comment: the next reader trusts
      it and stops looking.
      Also from the same review: the `outcome_unknown` sentence is now written
      once in `outcomeUnknownMessage()` rather than hand-copied into two
      branches — it is what the model reads, so drift between the copies would
      be drift in an instruction. The over-approximation for a thrown error is
      now stated where it happens: a refused connection or a failed DNS lookup
      provably never left this process and still reads as unknown, because the
      two mistakes are not symmetric. And the 429 and 401/403 write tests now
      assert the **send count**, not only the code — the lens found,
      deterministically, that a regression resending a write after a 401 would
      have matched `auth_failed` and passed.
      Proof: mutation, not assertion-RED, because every change is a comment, a
      message, or a strengthened assertion. Deleting the 429 exception from
      `mayRepeat` now fails the exhaustion test that previously passed it,
      which is exactly the gap the lens named. Restored.
      `pnpm -r build` clean, `pnpm typecheck` clean, `pnpm test` **731
      passing**, unchanged.

- [x] **T5e — a refusal is not more true the third time.** Route: inline, two
      files, the control flow fully traced first.
      The fix is one line, and it is the one the three previous records kept
      circling: **a `ConduitError` reaching the `catch` is a decision this loop
      already made, never a transient failure.** That is provable rather than
      stylistic — `#send` runs `fetch` and nothing else, so the only
      `ConduitError`s that can arrive were thrown by the `try` above: refused
      credentials, or a status it judged final. Retrying a decision is the
      whole defect.
      So the catch rethrows every `ConduitError` at the top. The `auth_failed`
      special case it replaces became redundant, and the inner rethrow became
      dead code; both are gone. `!safeToRepeat` is left with exactly **one**
      job — stop a thrown failure whose repeat was never safe — which is what
      the T5c readability finding asked for and what makes the comment true.
      Every other branch is unchanged, each traced before the edit: a GET
      answered 503 still retries, a POST answered 503 still stops at one, a 429
      still repeats whatever the method, a thrown timeout on a GET still
      retries.
      Proof: assertion RED, not a load failure — `expected "spy" to be called 1
      times, but got 3 times` on a GET answered 400 and on one answered 404.
      Then green, and re-probed against the rebuilt client: `GET 404 -> 1`,
      `GET 400 -> 1`, `POST 400 -> 1`, `POST 503 -> 1 outcome_unknown`,
      `GET 503 -> 3`. The last one is the point — a 503 *is* transient, and
      this change must not touch it.
      The `describe` was renamed from "repeating a request that writes" to
      "deciding whether to repeat a request", because it now holds a read.
      `pnpm -r build` clean, `pnpm typecheck` clean, `pnpm test` **733
      passing**, core 147 → 149.

## What comes after this

**The panel's OAuth button moved into this feature** as T7 to T10, at the
operator's request. What stays true is the honest part of the old note: the
button removes the last step of seven, not the first six. Every operator still
creates a Cloud project, enables the API, configures a consent screen, adds
themselves as a test user, creates a Desktop client and pastes an id and a
secret. conduit cannot ship an OAuth client of its own, because this repository
is public and a committed `client_secret` is not a secret.

What the button is actually worth is the seventh step, which is the one that
comes back every week while the project sits in Testing.

Built as T7 to T10 describe it, it is not Google-specific: authorization code
plus PKCE is an RFC, and the same route serves Gmail, Drive, Strava, Notion and
Spotify.

**Write tools in the other connectors.** The direction this feature serves is
not "conduit can write to Google" but "conduit can write anywhere it can read" —
read a training plan from duin, choose food against it, put it in the Mercadona
basket. Calendar is first because it has a use case waiting and the lowest
possible blast radius: a wrong event is deleted in two seconds.

A basket is the next honest step. **Paying is not**, and it is worth writing down
why while nobody is asking for it yet. Every write this project has considered is
reversible by the operator in the service's own UI. A payment is not: it moves
money on a model's inference, with no transaction and no rollback, and the
failure is not "wrong answer" but "wrong answer that cost €90". If it is ever
built it belongs behind something stronger than a flag — a confirmation the
operator gives per call, not per session — and that mechanism does not exist
here and is not designed. Until then the line is: conduit fills the basket, a
human presses pay.

## Progress

**Every task is done.** T6 closed last, and that ordering is not an accident:
it is the task that makes the documentation agree with the code, and the code
stopped moving when T5e landed. Running it any earlier would have documented a
shape that was still changing.

**On 2026-11-11 it met a live account for the first time**, and the read half
survived contact. The operator created their own Google Cloud project, the
panel's sign-in button ran the PKCE flow and wrote a refresh token into the
store without anybody pasting one, `conduit check gcal` answered `ok`, and
`conduit capture gcal` mapped a real `events.list` with `list_events` reporting
`ok`.

**The empty-window risk is closed, and it was not real.** Google answers an
empty window with `items: []` — key present, array, length zero — so
`packages/core/src/mapper.ts:350` was never going to throw on a quiet week.
Core needs no change. Written down in
`adapters/gcal/src/__fixtures__/README.md` so the same suspicion does not get
re-opened from the same reasoning.

**The write half ran the same day**, for the first time:
`gcal_create_event` through the real MCP server
(`conduit serve gcal --allow-writes=gcal_create_event --secret-key-file ~/.config/conduit.key`),
driven by an MCP stdio client, credentials from the encrypted SecretStore. What
was observed is the **mapped tool output**, not the raw Google response.

- A timed create succeeded (`isError: false`). `2026-11-12T09:00:00+01:00` was
  echoed back with exactly that offset, and the mapper read it.
- An all-day create succeeded. `start: 2026-11-14`, `end: 2026-11-15`,
  `allDay: true` came back unchanged, so the write side is exclusive too and
  passing the convention through was correct. This is a round trip through
  create, not an independent read of an all-day event Google made.
- `calendar.events` alone was enough to insert: both calls returned 200.
- The insert response maps to the shape a list item has and leaks nothing:
  no `attendees`, `organizer`, `creator`, `hangoutLink` or `conferenceData`. A
  `gcal_list_events` over the same window returned both events byte-identical
  to what insert returned, `truncated: false`.
- Three malformed requests were refused locally, before any HTTP call: `end`
  before `start` and an instant with `allDay: true` as `invalid_input`, and a
  whitespace-only title by the input schema (`-32602`). The question of whether
  a 400 arrives legibly is therefore avoided, not answered; a body that passes
  local validation and is refused by Google has not been seen.

**The second half happened the same day, and `verifiedAt` is now
`"2026-11-11"`.** Two scrubbed recordings of real responses were committed:
`adapters/gcal/src/__fixtures__/events.live.json` (`events.list`, through the
exact query `list-events.ts` sends) and `event-insert.live.json`
(`events.insert`). The owner's address was replaced with `owner@example.test`,
`htmlLink` rebuilt (its `eid` base64-encodes the address) and `iCalUID`
normalised; a verifier confirmed the real local-part survives nowhere.
`conduit capture gcal --write` then collapsed nothing: every candidate list in
`mappers.json` already held exactly one documented spelling. In that report
`recurring` and `truncated` matched nothing, which is the correct answer for two
`present` rules over a window with no recurring event and no second page.

What the recordings settled: Google omits `description` and `location` rather
than sending null (the all-day event has neither key); a timed `start`/`end`
carries `timeZone` beside `dateTime`, which the mapper ignores; the list
envelope has no `nextPageToken`, and no `nextSyncToken` either, because the
connector always sends `orderBy=startTime` and Google omits it when ordered (an
earlier probe that saw it had not sent `orderBy`); and an insert response has
the same key set as a list item, with `creator` and `organizer` present on both
and no `hangoutLink` or `conferenceData` on either. That last point is
*not observed*, not *never sent*: the request asked for no conference. The
recordings are exercised by `adapters/gcal/src/tools/live-fixtures.test.ts`.

The `*.hypothesis.json` fixtures stay, as constructed adversarial cases: they
hold what the live account did not have (a recurring instance, a `tentative`
event, and an event with attendees, a conference and a meeting link, the only
proof the mappers drop other people's identities).

**What is still one account's worth of evidence.** One account, one calendar,
one window, one time zone (`Europe/Madrid`). No recurring or `tentative` event
was recorded, so those paths are covered only by invented fixtures.

T5 is the moment this feature's premise stopped being a claim. The project had
twelve read tools and a write gate that had never refused anything; it now has a
write tool, and the gate refuses it by default and opens it by module id or by
qualified tool name. Nothing about that was provable until a write tool existed.

T10 landed in one delegated writer, RED first (9 failing web cases on absent
`data-signin`, `data-signin-note` and a missing `startSignIn`), 642 tests green.
The button is decided by `module.oauth !== undefined` and nothing else, and its
wording is built from `displayName`, so the same route serves Gmail, Drive,
Strava or Spotify without a word of it changing.

**The brief was wrong about one thing, and the writer was right to say so.**
It specified `window.open(url, "_blank", "noopener")` and a `null` return as the
popup-blocked signal. Per the HTML standard, requesting `noopener` makes
`window.open` return `null` **whether or not a tab opened**, so that check would
have reported every successful sign-in as blocked. `dom.ts` now opens without
the feature string and severs `opener` on the returned window instead: the new
document cannot run script before that synchronous line, so the isolation is
the same and the return value stays meaningful. Pinned in `dom.test.ts`.

Two more decisions the writer made and that are kept. `startSignIn` refuses a
returned URL that is not `http(s)`, because that address becomes an `href` when
a popup is blocked and a `javascript:` href would run script — the server
already checks the declaration, and the page does not lean on that alone. And
the `client_id_missing` message names the **environment variable** rather than
the credential field, because the table beside it lists variables, so that is
the name the operator can actually find on the page.

The sign-in finishes in a tab this page cannot see into. A one-shot `focus`
listener reloads once when the operator comes back, and re-opens the row they
were working in; a second sign-in removes the first listener before adding its
own. No polling: a timer would keep running for a sign-in nobody ever finishes.

**The T10 review (`review-9887052821f1fda0`, medium, one reliability lens)
approved with three advisory findings, and one of them was a real defect.**
The one-shot `focus` listener was armed *before* the tab opened. When a popup
blocker refused the tab, the page fell back to a link — and that listener was
still waiting. Coming back to the page for any reason, including clicking the
browser's own popup-blocked control, ran `load()`, redrew the row, and took the
fallback link with it; the listener was spent, so a later real return would not
refresh either. The only way out of a blocked popup could disappear before it
was used. The listener is now armed inside the branch where a tab actually
opened. The old comment claimed arming it early guarded against a provider
handing focus back "before the next line runs" — that cannot happen: `openTab`
is synchronous, so no event reaches the page between it returning and the next
statement. Fixed in the commit this record ships in.

The second finding, `R3-fakecli-suffix-collision`, was a latent test-fixture
trap: `fakeCli` named its file after the override's **keys**, so two tests
overriding the same key with different values would have written the same file
and overwritten each other — the opposite of what its comment promised. The
name is now a hash of the declaration's content. Deliberately not a
`JSON.stringify` key filter: a filter array applies at every depth and would
have erased a nested value, recreating the same collision one level down.

The third, `R3-reload-on-return-untested`, is accepted as a boundary rather
than fixed. `main.ts` is the composition root — it holds the only mutable state
and the only event wiring in the directory, says so in its own opening comment,
and executes on import, so nothing in it can be imported by a test without
running the whole bootstrap. The panel also has no DOM environment: `dom.test.ts`
stubs `window` by hand. Testing `reloadOnReturn` means either adding a DOM
runtime or moving listener lifecycle out of the composition root, and neither is
worth doing for this slice. Recorded so the gap is visible instead of silent.

**Open question, not this task's to answer:** the Spanish copy in `i18n.ts`
already uses voseo (`probá`, `ejecutá` in `checkWhy`), while the file's own
opening comment says Spanish is "neutral and professional rather than
regional". T10's new strings follow the comment. One of the two is wrong and
the operator decides which.

T9 landed in one delegated writer, RED first (`oauth.test.ts` failing to load
at all, 24 of the new route tests failing on 404s from routes that did not
exist), 618 tests green, then 625 after the endpoint guard below. The three
decisions written down before anybody coded them all survived contact:
`GET /oauth/callback` sits above the session gate and a test calls it with no
cookie and no header; the bound address is plumbed from `listen()` into a
holder the handler reads, and both routes answer 503 until it exists; and the
hostile-extras test sets `redirect_uri`, `state`, `client_id`,
`code_challenge_method`, `response_type` and `scope` as `extraAuthorizationParams`
and pins that every one of them loses to the protocol.

Three things the writer decided that the brief did not, all kept:

- **The token request uses `redirect: "error"` and a 15s `AbortSignal.timeout`.**
  A redirect from a token endpoint would carry the client secret to wherever it
  points, and a hung one holds the operator's tab open with no way to tell.
- **Pending authorizations are capped at 32, oldest evicted first.** The TTL
  sweep alone does not bound the map against a start route called repeatedly.
- **A 200 that is not JSON counts as a refusal, not as a missing refresh
  token.** The two need different sentences, and only one of them is the
  "a grant already exists" case worth explaining.

One guard added after the writer returned, because its own comments asked for
it. `authorizationUrl` justified the parameter ordering by treating the
declaration as data an attacker might control, but neither endpoint's scheme
was checked: the authorization URL carries a client id and the token URL
carries a client secret, so `http` puts one of them on the wire in cleartext.
`checkEndpoints` now requires `https` for both, the start route calls it before
minting any state, and `exchangeCode` refuses before the request rather than
after. A threat model applied to half a surface is worse than none, because it
tells the next reader the whole surface was considered.

The T9 review found one real defect and one real gap, both fixed in a
follow-up commit. `exchangeCode` read the body with `response.json()`, which
hides two different failures behind one `undefined`: the 15s timeout and the
connection both still apply while the body streams, so a body that timed out or
reset arrived as `refused`. The operator would have read "the token endpoint
refused the code" about an endpoint that never answered — exactly the
misdiagnosis the typed `ExchangeFailure` exists to prevent. It now reads
`response.text()` and parses separately, so a failed read is `unreachable` and
an unparseable body is `refused`. The gap was that `bad_oauth_declaration` was
proved only at the unit level; a route test now pins the 500 and its body.

**Known gap, deliberately not handled:** a panel bound to a LAN address rather
than loopback or a wildcard produces a `redirect_uri` with that address, and
Google refuses a non-loopback `http` redirect. The same applies to a container
publishing the port on a different host port than the one bound inside. Both
fail visibly at the provider with its own message rather than silently, and
both are configurations the operator chose; a `publicUrl` option is the answer
if it ever comes up, and it is not this feature's to invent.

T8 is 112 insertions and no deletions across four files, 566 tests green. The
panel **restates** `OAuthSpec` as its own `PanelOAuth` instead of importing it
from core, which is the same choice the file already made for `InspectOutput`:
`conduit inspect` is the contract between them, and the CLI's contract test is
what pins its shape. Importing the type would have coupled the panel to a
package it does not otherwise need, for a guarantee the test already gives.

The CLI test also pins the thing that matters most here: with all three
`CONDUIT_GCAL_*` variables set to marker values, `conduit inspect gcal` emits
none of them.

T7 landed in one delegated writer, RED first (5 new gcal cases failing on an
`undefined` `oauth`), 563 tests green. One thing it did beyond the brief and
was right to: `adapters/gcal/src/session.ts` now **exports** its token origin
so the manifest builds `oauth.tokenUrl` from it instead of spelling the host a
second time. The host a client secret is sent to should have one owner.

One correction applied after the writer returned: its comment justified
`prompt: "consent"` by claiming Google issues a refresh token only on the first
grant. Google's installed-app documentation says the opposite — a refresh token
is *always* returned for an installed application. The parameter stays, because
the weekly re-authorization consents to a grant that already exists and that is
the case the same documentation names it for, but the stated reason was wrong
and a wrong reason in a comment outlives the person who wrote it.

Also landed with T1, and not in its scope: `.gitignore` gained the
`docs/research/` rule. It was written in cc58696 on `feat/duin-connector`, which
is *after* this branch's base, so capture notes recording a real account's hosts
and response shapes were sitting untracked and one `git add -A` away from the
history. Branching from an earlier commit carried that hole in; closing it is
not optional and does not wait for a task.
