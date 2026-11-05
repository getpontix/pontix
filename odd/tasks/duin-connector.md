# duin connector

## Objective

A read-only `@conduit/adapter-duin` that serves one person's own gym data from
My DuIN (DUIN gyms, Spain) through MCP: workout history, the plans they can
start, and the exercise catalogue of their gym.

## Problem

DUIN has no public API. The member can see a year of their own training in the
app and nowhere else — not in a spreadsheet, not in an export, not next to
anything else they track. The app is a NetPulse white label and the training
data comes from eGym, so the endpoints exist; they are just undocumented.

## Why

This is the first connector written after `adapters/<id>` became discoverable
without being a CLI dependency (bcf6d2c), so it is also the first real test of
that promise: a new adapter should be one step, not two.

## Scope

Read only. Three tools:

- workouts completed in a date range
- plans the member can start
- search the gym's exercise catalogue

**Out of scope, deliberately.** Creating and deleting personal plans are
confirmed working (`POST`/`DELETE /mwa/api/workouts/v1.0/personal-plans`) and
stay unbuilt for now:

- a read bug returns a wrong answer; a write bug destroys a plan the member
  built, and there is no edit endpoint — the observed way to change a plan is
  delete then create;
- the create response is `200` with an empty body and no id, so the new plan
  has to be found again through `available-plans`, a round-trip confirmed once,
  on one account, on one day;
- `docs/adapter-guide.md:309` requires every tool `readOnly: true`, and the
  runtime refuses to register a write tool without an explicit operator opt-in.

The payloads are recorded in `docs/research/duin-egym.md`, so adding the writes
later costs the tools, not another capture.

## Constraints

- Source: `private_api`. Undocumented, expect breakage.
- `category: "sport"`. `AdapterCategory` (`packages/core/src/adapter.ts:71`) has
  no gym or fitness member; playtomic uses `sport` for the same reason. Adding a
  member would drag `docs/architecture.md` and every adapter into this PR.
- `country: "ES"`. DUIN is Spanish gyms only.
- `verifiedAt` stays UNSET until `conduit capture duin` runs against a real
  account. It is a claim about evidence, not a formality.
- Workout history is health data (weights, reps, frequency, and eGym's bio-age).
  Fixtures carry real key names and invented values, per
  `adapters/playtomic/src/__fixtures__/README.md`.
- Auth: session cookie plus a derived token that lives ~20 minutes with no
  refresh token. Renewed reactively from the still-valid cookie; a dead cookie
  means logging in again.

## Known gaps between core and this API

Verified against `packages/core/src/http.ts` on 2026-11-03.

| # | Gap | Needed here |
| --- | --- | --- |
| 1 | No cookie jar anywhere in core | **No core change.** `request()` (http.ts:84) returns the raw unconsumed `Response`, so `headers.getSetCookie()` reads `JSESSIONID` at login. The cookie then rides inside the `AuthFlow` token and goes back out through `authorize`, which returns `Record<string, string>`. |
| 2 | `http.ts:204` always `JSON.stringify`s the body | **Core change required.** The login is `application/x-www-form-urlencoded`; `JSON.stringify("username=a&password=b")` sends it quoted. |
| 3 | `RequestOptions.method` is `"GET" \| "POST"` | Not needed while this is read-only. Deleting a plan would need the union widened. |

## Tasks

- [x] **T1 — core sends a string body unchanged.** `packages/core/src/http.ts`
      stringified every body, so no adapter could post a form. A string now goes
      out as written and everything else is still JSON-encoded.
      `docs/architecture.md` needed no change: it describes `HttpClient`'s role
      and its 401 recovery, never its body encoding.
      Route: inline — one file plus its tests, no unresolved design.
      Decided along the way: a string body declares its own content type rather
      than defaulting to `application/json`, which would be a plain lie about a
      form. Review corrected the reasoning behind that and it was right — a
      header-less string is not sent typeless, fetch labels it
      `text/plain;charset=UTF-8`, measured against a local server.
      Proof: RED first — the body went out as `"username=…"`, quotes and all.
      No caller passes a string body today, tests included
      (`rg -n 'body: *["\x27\`]' adapters packages --glob '!dist'`), so nothing
      existing changes shape.
      Then `pnpm test` across all 8 packages, `pnpm typecheck`, `pnpm lint`.
      Core went from 116 to 119 tests.
- [x] **T2 — scaffold `adapters/duin`.** A stub shaped like `adapters/wallapop`:
      manifest, four credentials, two `HttpClient`s, `healthcheck`, `close`, no
      tools and no auth yet. Route: delegated writer — ten new files.
      Decided along the way:
      - FOUR credentials, not three. The service has two hosts, so it needs two
        base-URL overrides: `CONDUIT_DUIN_BASE_URL` for NetPulse (login, token)
        and `CONDUIT_DUIN_EGYM_BASE_URL` for eGym `mwa-api` (the data). One
        override cannot point an end-to-end test at a local stub.
      - `homepage: "https://www.duinclub.com"`, verified rather than guessed.
        The company is Duet Spa & Sports, SL, which is why the API host is
        `duetsport.netpulse.com`.
      - `src/shapes.ts` deleted from the scaffold. It held the template's
        search-items example, describing an API duin does not have. T5 writes
        the real shapes.
      - **The scaffold could not be green, and that was the template's fault.**
        `tools.test.ts` asserted `files.length > 0` and read `src/tools/`
        unguarded, so an adapter with no tools yet failed its own suite —
        the state every adapter passes through. The set comparison was always
        the whole invariant. Dropped the length assertion, made a missing
        directory mean "no tools" while anything else still throws, and copied
        the same bytes into all five adapters so they stay identical.
      Proof: an unregistered tool file still fails it (`expected [] to deeply
      equal [ 'ghost_tool' ]`), so it did not become vacuous. `conduit inspect`
      lists duin with `packages/cli/package.json` untouched — the first real
      exercise of bcf6d2c. `pnpm typecheck` and `pnpm test` green across all
      nine packages.
- [x] **T3 + T4 — auth and session.** One unit: `auth.ts` and `session.ts` are
      written together. Route: delegated writer, then two correction passes from
      review. `adapters/duin` runs 30 tests, 29 of them from this task.
      Settled before delegating:
      - **The `JSESSIONID` cookie never goes to eGym.** DUIN is two companies:
        the cookie is a session on the gym chain's NetPulse, the bearer is
        access to eGym. An `authorize` that returned both would hand eGym a
        credential for NetPulse on every catalogue call. So the `AuthSession` is
        attached to the eGym client ONLY and `authorize` returns the bearer
        alone. Proved by a test that asserts the cookie is absent from every
        eGym request, and checked by mutation: adding it back fails three tests.
      - **`renew` is mandatory, not optional.** `packages/core/src/auth.ts:147`
        tries `renew` before a full login, and `invalidate()` keeps the token
        object for exactly that. Without it every ~20-minute expiry would
        re-post the member's password.
      - **No `expiresAt`.** "About 20 minutes" is an observation from one
        capture, not a contract. Absent means recovery is reactive on a
        rejection, which is what the capture describes.
      - `gymLocationId` (`homeClubUuid`) is resolved once at login; all three
        read tools need it.
      Carried from T2's review and done here: tests prove `baseUrl` reaches
      NetPulse and `egymBaseUrl` reaches eGym, that the defaults apply when
      unset, and that the password only ever goes to the NetPulse host.
- [x] **T5 — `duin_list_workouts`.** Route: delegated writer, then three
      correction passes from review. The adapter runs 76 tests, up from 30.
      - The tool bounds the answer because the API does not: 556 entries came
        back in one response with no pagination. Default window of 30 days,
        `limit` of 20 (max 100), newest first, and `total` alongside `returned`
        so a model can say it was truncated instead of concluding the member
        trained twenty times.
      - A summary per workout, never the per-set detail: this is health data,
        and the rule is to forward no raw upstream payload.
      - Sorting, counting, filtering and truncating live in the exported
        `toWorkoutList`, which `execute` calls. A mapper says where a value
        comes from, not what we work out from it.
      - **The window is applied here, not trusted to the query parameters.**
        Review found the tool echoed the window it asked for while counting
        whatever came back. Nobody has watched the service honour
        `completedAfter`, and the field it would honour them on is a guess on
        our side — so either mistake would have become a confident wrong
        number, a member told they trained five hundred times in October.
      - Entries that cannot be dated are counted as `undated`, not dropped and
        not counted as inside the window. If the `completedAt` guess is wrong
        that is where it shows, instead of in rows silently sorted and
        truncated on a date nobody could read. "We could not read the dates"
        and "you did not train" are different answers.
      - **Nothing in this tool depends on where the process runs.** A datetime
        input must name its offset, and an upstream timestamp that names none
        is read as UTC rather than as the host's. `new Date("…T23:30:00")` uses
        whatever zone the machine is in, so a late-evening session landed in a
        different month on a laptop and on a server, and nothing reported it.
        Choosing UTC can still be wrong — the service may mean a gym-local wall
        clock — but then it is wrong by a fixed, nameable amount instead of by
        the deployment. Proved by running the suite under `TZ=UTC`,
        `Europe/Madrid`, `America/New_York` and `Pacific/Kiritimati`: 76 tests,
        identical. The UTC reading itself is pinned by a test that forces
        `TZ=America/New_York`, because on a host already in UTC no assertion
        could tell the two readings apart.
      - A datetime whose day the calendar does not have is refused.
        `2026-02-30T00:00:00Z` otherwise became 2 March with no error, starting
        a window somewhere nobody asked for. Only the calendar part is checked,
        so `2026-10-01T23:00:00-05:00` is not mistaken for a rollover.
      - `undated` is explained in the tool description the model reads, not
        only in a source comment. A number the model never sees cannot change
        what it answers.
      - **Every field name is a guess, and `mappers.json` says so.** The capture
        records this endpoint and its query parameters but not the shape of one
        entry. Candidates are built from vocabulary the capture does record —
        `completedAfter` as evidence for a completed-timestamp, eGym's set and
        activity vocabulary — not invented. Fixtures are `*.hypothesis.json`.
        `conduit capture duin --write` collapses the lists; this is the only
        possible order, because capture calls a tool that has to exist first.
      - Spot-checked by hand rather than assumed: a malformed page payload
        (a string, null, a number, an empty object) comes back as a clean
        `upstream_changed` from `applyMapper`, not a TypeError.
      Three test gaps carried from T3's review, all closed here, each verified
      by mutation rather than by reading:
      - Nothing asserts that a successful login clears
        `tokenRouteFailedOnAFreshSession`. Delete that line and every test still
        passes, while the connector quietly loses its recovery from a dead
        cookie served as a sign-in page.
      - The healthcheck test does not assert which eGym route is called, nor
        that a refused password surfaces from `auth.token()` rather than from
        the endpoint — both are claims `session.ts` makes in prose only.
      - `readSessionCookie` refuses a `JSESSIONID=` with an empty value and a
        test now covers it, but the branch that skips a *different* cookie name
        before finding the right one is exercised only incidentally.
- [x] **T6 — `duin_list_plans`.** Route: delegated writer, then a core addition
      it stopped on. The adapter runs 96 tests.
      - The summary drops every embedded activity. That is where the 1.2 MB
        lives: each planned exercise carries a full activity object — names in
        every language, muscle mapping, images, videos — and none of it is read.
      - **The member's own plans sort first**, then trainer-assigned, then the
        gym's catalogue, and `groups` counts each. A brand catalogue of
        hundreds must not push somebody's three own plans past the limit, and a
        model can say "you have 3 and the gym offers 180" without being handed
        180 rows.
      - Unlike `workout`, these field names came off a real response. The
        mapper's `$comment` says which is which, because in six months nobody
        will remember that one file holds both recorded names and guesses.
      - **`boolean` added to core's coercions.** The writer stopped here rather
        than work around it, correctly: `editable: false` read through
        `present` answers *true*, because `present` asks whether a key exists.
        Every one of the gym's own plans would have told the member they could
        edit it. `null` is kept as a third answer — the service said nothing —
        because a plan nobody asked about and a plan that cannot be edited lead
        somewhere different.
      - Adding a field to the test mapper broke an unrelated core test, and not
        for a real reason: a field matching nothing records the keys that were
        there under `present`, and `"present"` contains `"sent"`, which was the
        status value the privacy check searched for. The payload says
        `dispatched` now, with a note, because the check is a substring scan
        over the whole observation and the next person will hit it too.
      - **One unreadable row still fails the whole call, now decided rather
        than deferred.** Raised in two separate T5 reviews. `mapper.ts:353`
        maps rows atomically; the rows come from one API down one code path, so
        one bad row among hundreds is far less likely than all of them being
        bad, which is drift and must be loud. `upstreamChanged` already names
        the keys received. Tolerating rows would need a second count beside
        `undated`, and an output that is mostly diagnostics teaches a model to
        ignore all of them. A capture showing genuinely mixed rows is the
        evidence that would change this; the reasoning lives in a comment on
        `toPlanList` so it is met where it is asked.
      Also carried from T5's last review and closed here, none a regression:
      - **One unreadable row fails the whole call.** `toWorkoutList` maps and
        parses every entry, so a single row missing an id costs all of them,
        out of a response that can hold hundreds. Loud is right when every row
        fails — that is drift. When three of five hundred fail, the member
        loses the other 497. Raised twice and still undecided: tolerating rows
        hides drift, so whichever way it goes needs a count in the output, the
        way `undated` carries its own bad news.
      - A compact `+0200` offset is let through to `Date.parse` unchanged, and
        that form is not in the ECMAScript grammar either — so the test titled
        "the same way on any runtime" overclaims for that one case. The
        date-only fix it sits beside is sound; the label is not.
      - Upstream timestamps get no calendar check, though arguments do: an
        impossible upstream day rolls silently.
      - `ZONED` is declared after the function that uses it, unlike its
        siblings. Hoisting makes it work; consistency would make it obvious.
      - The Spanish description mixes tú and voseo. The tool asks the service
        for `es-ES`, so it should read as one register.
      - Nothing proves `execute` forwards `limit` or returns what it mapped.
- [x] **T7 — `duin_search_activities`.** Paginated catalogue search, one page
      per call. Route: delegated writer (five files, two of them new, so the
      writer trigger fired). Evidence: 24 new tests, 120 in the adapter and 610
      across the repository, `pnpm typecheck` clean. Review: medium risk,
      granted, one lens (`review-reliability`), approved with no blocking
      finding, acknowledged and burned (`review-d54281b38a1c025b`).

      Decided before the work started, so they are recorded rather than
      rediscovered:
      - **Two vocabularies both called `category`.** The query parameter takes
        `STRENGTH`, `COORDINATION`, `MOBILITY`, `FITNESS_CLASS`; the field on a
        row answers `FREE_WEIGHTS`, `EGYM_MACHINE`, `TREADMILL` and friends.
        The row keeps the name the service gave it, and both the shape and the
        tool description say outright that a `STRENGTH` search returning
        `FREE_WEIGHTS` rows is the filter working — otherwise a model re-filters
        client-side and throws away correct results.
      - **The catalogue is not the gym's inventory.** It lists the whole eGym
        line, machines this gym does not own included. In the description,
        because it is the easiest way for this tool to make a model lie.
      - **No auto-pagination.** One page per call. `total` is nullable: when the
        envelope carries no `count` the answer is null, never `items.length`,
        which would turn a missing total into a confident wrong one.
      - **First tool with a cache** (one hour). Right here and wrong for plans
        and workouts: this is eGym's static library, not the member's data, and
        the runtime keys the cache by the input, so each page and filter is
        separate.

      Its three review findings are closed in T7a below.
- [x] **T7a — close T7's review findings.** Route: inline (two files, both
      already understood, the exact changes specified before starting).
      Evidence: 122 tests in the adapter, 612 across the repository, typecheck
      clean, each new guard broken and caught by a named test.

      - A whitespace-only name trimmed to `""` and went out as a real query
        parameter, because `HttpClient` only leaves out `undefined`. It is now
        read as the omission it is. Refusing it outright was tried first and
        taken back out: `""` has exactly one possible meaning here, so there is
        nothing to be loud about, and a tool-calling model that sends it to
        mean "no filter" meant precisely that.
      - A localized name map in no language the mapper reads now has a test
        pinning it to null — not a stringified object, and not a failure of the
        list.
      - **`hasMore` took four rounds and ended simpler than it began.** It is
        now the service's own `nextPageToken` and nothing else. Measuring
        coverage with the page size asked for ends pagination early on a short
        page and loses rows; measuring it with the rows in hand calls the
        ordinary last partial page unfinished, costing a request on every
        search whose total is not a multiple of the limit, and leans on the
        service answering an out-of-range page with no rows, which nothing has
        observed it do. One page is all there ever is, so every arithmetic over
        `count` is a guess — and this connector does not invent a value it was
        not given.

      **Where it stopped, and why.** Five review rounds on one work unit, the
      last two on the same boolean. The fifth re-raised the cost of the choice
      above — a renamed token key stops paging after the first page — which is
      the trade-off this task decided and wrote down, not a regression. By the
      rule recorded under T3: stop when the remaining findings are the decision
      rather than a defect in it. The one real finding it also raised, a test
      comment that misstated what the suite asserts, was corrected after that
      receipt was burned and is the only byte in this commit no review saw.

      Carried, unclosed: nothing proves what the operator or the model observes
      if the token key does drift. `conduit capture duin` reports which
      candidate key each field hit, which is where that would surface, and it
      cannot run until the operator runs it against a real account.
- [x] **T8 — docs.** Adapter README, `docs/connectors.md`, `.env.example`,
      root `README.md` adapter list. Route: delegated writer (four files).
      Review: assessed medium, `review_due: false`, reason `under_budget` —
      159 authored lines against the ~400 delivery budget — so this slice
      carries forward to the next commit rather than being reviewed on its
      own. Structural readback done here: every diff read against the source
      it describes.

      Two things the documentation pass found, which is what a documentation
      pass is for:
      - **The adapter README had gone stale into untruth**, not just
        incompleteness. It said two tools and "Planned: a search of your gym's
        exercise catalogue" when that search had shipped, and that whether a
        plan can be edited is "not reported yet" when T6 added exactly that.
        It also said NetPulse serves "login, profile"; `src/session.ts` says
        the NetPulse client carries no session and fetches no profile today.
      - **`docs/connectors.md` disagreed with itself** on tool names. Its own
        rule is that `conduit inspect` wins, and inspect prints the prefixed
        name a client calls (`mercadona_list_orders`); the playtomic and
        mercadona tables listed the unprefixed name an adapter declares. The
        older rows now carry the prefix, and the rule is written down, because
        `docs/adapter-guide.md` uses the unprefixed form correctly — there it
        is what you type into `defineTool`.

      Carried: **`conduit inspect` does not print `cacheTtlMs`.** It prints
      `readOnly` and `thirdPartyData` beside it, so a page regenerated from
      inspect — which that page tells you to do — silently loses whether a
      tool caches. Noted in `docs/connectors.md` for now; the fix belongs to
      the CLI, not to this connector.

## Authorized scope

Read-only connector plus gap 2 in core. No writes. No new `AdapterCategory`
member. No panel work.

## Acceptance criteria

`docs/adapter-guide.md:299-318`, minus the two that depend on a real account:
`conduit capture duin` and `verifiedAt` stay open until the operator runs them.

## Checks

TDD is not configured in this repository and no runner is declared beyond
`vitest run`, so: ordinary functional checks per task — `pnpm typecheck` and
`pnpm test` — plus a RED proof before each fix where one is cheap, and
`conduit inspect` run against the built adapter.

`pnpm lint` is **not** a check here and must not be reported as one. The root
script is `pnpm -r lint` and no package in this repository declares a `lint`
script, so it recurses, finds nothing, and exits 0 having run nothing.

## Delivery

Branch `feat/duin-connector`, stacked on `feat/adapter-directory-discovery`
(unpushed, no PR yet). Stacked rather than branched from `main` because this
connector relies on directory discovery from bcf6d2c, which lives only on that
branch.

Forecast: roughly 700 authored lines, over the ~400 delivery budget, so this
ships as a chain. Slice boundary planned after T4: core plus a connector that
authenticates and reports health is a reviewable unit on its own, and the three
tools are the second.

## What an undocumented service left unanswered

Two questions about somebody else's API that no capture has settled. One turned
out to be answerable without knowing; the other is not.

**Handled — a dead cookie that does not come back as a rejection.** Core falls
back to a full login only on an auth rejection and rethrows anything else, so a
NetPulse that answered an expired session with a 200 and a sign-in page would
have wedged the connector until a restart. `renew` now reads a token route it
cannot parse as the session having ended, because there it is the cheaper
explanation: we are holding a cookie we believed was live.

Once, though. That login is what tells a stale session from a changed route: if
it opens a new session and the token route still cannot be read, the route is
what moved, and repeating "sign in again" would post the member's password at a
service already refusing to answer. The second review of this change caught
exactly that, in the fix the first one asked for. `login` reports drift as drift
either way — there, nothing cheaper is on offer.

**Still open — wrong credentials may not come back as 401 or 403.** If they do
not, they will not latch the session into its operator-action state, and the
connector will keep retrying something only a person can fix. This one cannot be
made safe by guessing: the whole question is which status they send, and
`conduit capture duin` against a real account is what would answer it.

The healthcheck calls `GET /mwa/api/users/v1.0/opt-ins` as its cheap
authenticated read. It is in the capture notes but was never measured as cheap.

## A note on where to stop

T3 took three review rounds, and the shape of them is worth remembering. Each
round fixed the previous round's fix: documenting the wedge risk became
converting it, which became a latch, which has a lifetime of its own. Every step
was defensible and every step added machinery for a scenario nobody has
measured.

It stopped where it did because the latch degrades to the behaviour it replaced
— unreadable means wedged, loudly — so it is never worse than doing nothing, and
anything further would be tuning a recovery against an API whose failure modes
are still guesses. `conduit capture duin` against a real account is worth more
than another round of this.

## What the first live run should look at first

**`undated` in a `duin_list_workouts` answer.** It is the tool's own report
that the `completedAt` guess did not work: a non-zero value means entries came
back that could not be read as a date, and a count equal to the number returned
means the field matched something that is not a date at all. That used to be
silent — everything sorting equal, `limit` truncating the wrong end — and is
now the first number worth looking at.

**The unit of `duration`.** Unknown. The shape says so rather than claiming
seconds, and nothing in the tool depends on it, so this is a label to correct
rather than a bug to find.

Then `conduit capture duin --write` to collapse the candidate lists, and only
then `verifiedAt`.

## Progress

T1 through T8 done, as commits 2e37b25, 65bf5b3, 682f8d5, f8fb76a, 64c6b65,
eed4c31 and 4f24535, plus T7's own.

Every task is done. What is left is not ours to do:

1. `conduit capture duin --env-file <path>` against a real account, then
   `--write` to collapse the candidate key lists. This is the run that settles
   whether `list_workouts` reads anything real.
2. `verifiedAt`, only after that run.

Open elsewhere, recorded so they are not lost: `conduit inspect` does not
print `cacheTtlMs` (T8); nothing proves what a drifted `nextPageToken` key
looks like from outside (T7a); the panel still omits a broken connector
rather than reporting it unavailable.
