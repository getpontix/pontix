# gcal_delete_event

## Objective

Give the gcal connector a third tool, `gcal_delete_event`, so that an assistant
that can create an event can also take one back. Today it can only create, and
removing the three test events this connector's own live run produced had to be
done by hand over raw HTTP, because no tool existed.

## Problem, and why it is not just "add a DELETE"

Two things make this more than a fourth endpoint.

**Core cannot send a DELETE at all.** `packages/core/src/http.ts:22` declares
`type HttpMethod = "GET" | "POST"`, and `SAFE_TO_REPEAT_BY_METHOD` at
`http.ts:49` is a `Record` keyed by that type specifically so that adding a
method *fails to compile* until someone answers the question the comment asks:
"if we cannot tell whether the first send arrived, is sending it again
harmless?" That answer is a deliberate design decision, not a formality.

**This is the first tool in the repository that destroys something**, and the
caller is a model. `gcal_create_event` at worst produces a spurious event
somebody deletes. A delete with a wrong id removes something that mattered, and
the operator finds out when it is missing.

## What a live account settled, on 2026-11-11

Google's reference documents neither the success status nor what a repeat does.
Both were measured against a real account rather than assumed:

| Call | Answer |
| --- | --- |
| `DELETE` an event that exists | `204 No Content`, zero-length body, `content-type: text/html` |
| `DELETE` the same id again | `410 Gone`, reason `deleted`, "Resource has been deleted" |
| `DELETE` an id that never existed | `404 Not Found`, reason `notFound` |
| `GET` the event after deleting it | **`200 OK`** — the event is still there |

The last row is the load-bearing one. **A deleted event is not destroyed; it
becomes a tombstone** with `status: "cancelled"` and every other field intact.
It is invisible to `gcal_list_events`, which sends no `showDeleted`, but a `GET`
by id still returns it in full.

Two consequences follow, and both shape the design:

- A guard can read an event's current title before deleting it, and can tell
  "already deleted" apart from "no such event" without guessing.
- `outcome_unknown` is cheap to resolve here. For `gcal_create_event` the
  operator has to list a window and look. For a delete they `GET` the one id and
  read `status`. That is worth saying in the README, because it is the opposite
  of the advice create gives.

## Decisions

**`DELETE: false` in `SAFE_TO_REPEAT_BY_METHOD`.** Repeating a delete destroys
nothing extra, so the harm is not to the calendar. The harm is to the report: if
the first send landed and the retry sees `410`, a successful delete is handed
back as `upstream_unavailable`. `outcome_unknown` is the honest answer to an
ambiguous delete, and the tombstone makes it a one-request question.

**The tool takes `id` *and* `title`, and the title must match.** It reads the
event first, compares, and refuses without sending the DELETE when they differ.
One extra request buys a legible refusal in place of a destroyed event. This is
the guard that was used by hand when the test events were removed, written down
so it is not a matter of whoever is driving being careful.

**An already-cancelled event is a result, not an error.** The caller wanted the
event gone and it is gone. It is reported as such, and no DELETE is sent.

**No `thirdPartyData`.** The tool returns the id and title of the operator's own
event and nothing about anyone else.

## Scope

In: the core `DELETE` method and its repeat decision; the tool, its shape, its
registration and its tests; the adapter README, `docs/connectors.md`.

Out: `sendUpdates` and guest cancellation notices — this connector cannot add
attendees, so an event it created has none. Deleting from a calendar other than
`primary`. Restoring a cancelled event. Bulk deletion.

## Constraints

- The event id goes in the URL path. `#buildUrl` at `http.ts:303` does not stop
  `..` or `?`, so the id must be `encodeURIComponent`-ed by the tool.
- `requestJson` always calls `response.json()` and would raise
  `upstream_changed` on an empty 204 body. The tool uses `session.http.request`,
  which returns the raw `Response`, as `session.ts:69` already does for the
  healthcheck.
- `readOnly: false`, so the runtime leaves it unregistered without
  `--allow-writes`. Note that an operator who already granted `--allow-writes=gcal`
  gets this tool automatically; only `--allow-writes=gcal_create_event` keeps it out.
- No live-service calls in tests.

## Tasks

- [x] **T1 — core learns DELETE.** Widen `HttpMethod`, add the
      `SAFE_TO_REPEAT_BY_METHOD` entry with its reasoning, and test both the
      method reaching the wire and a 5xx on a DELETE producing `outcome_unknown`
      rather than a second send.
- [x] **T2 — the tool.** `delete-event.ts`, its result shape, registration in
      the manifest, and tests covering: the happy path, a title mismatch
      refusing before any DELETE, an already-cancelled event, a 404, a path-
      encoded id, and `readOnly: false`.
- [x] **T3 — documentation.** The adapter README's tool table and a section on
      what `outcome_unknown` means for a delete; `docs/connectors.md`.

## Acceptance

- `pnpm -r build`, `pnpm -r typecheck` and `pnpm test` all pass; the suite grows.
- A title mismatch sends no DELETE, proven by a stub that counts calls.
- A 5xx on a DELETE is `outcome_unknown` and is sent exactly once.
- No test touches a live service.

## Checks

`pnpm -r build && pnpm -r typecheck && pnpm test`. `pnpm lint` is a no-op in this
repo and is not a check.

## Delivery

Strategy: `single-pr`. There is no git remote, so there is nothing to chain;
slice boundaries here are review boundaries only. Forecast about 450 authored
changed lines across three work-unit commits, which is near the delivery budget
and is recorded here so a later slice does not come as a surprise.

TDD: off for this repo — tests accompany each work unit rather than preceding it,
which is what every existing connector's history shows. Runner: `vitest`, via
`pnpm test`.

## Progress

**All three tasks are done.** `2beb73e` taught core the method and recorded the
repeat decision; `1120903` built the tool; T3 is the documentation.

One decision changed during implementation, and it is the one worth knowing
about. The tool first reported `already_deleted` before checking the title, on
the reasoning that a caller who wanted an event gone has nothing left to
protect. That is wrong in the case the guard exists for: a mistyped id landing
on an unrelated cancelled event answers "already deleted" while the caller's
event sits untouched on the calendar. Nothing is destroyed, but a delete that
silently did not happen is reported as one that did. **The title is now checked
first, always.** The cost is a tombstone stripped of its title, which is refused
rather than claimed — and a real tombstone keeps its `summary`, which was
measured. `adapters/gcal/src/tools/delete-event.test.ts` pins both cases.

The guard reads `status` and `summary` raw rather than through the `event`
mapper, because the mapper may raise `upstream_changed` on a shape it does not
expect and a safety read that fails is a safety read that stopped working.

`calendar.events` permits deleting, measured on 2026-11-11 with that scope and
no other.

**The tool has now run against a live account**, through the MCP server with
`--allow-writes=gcal`. In one pass: a throwaway event was created; a deliberately
wrong title was refused, naming both titles, and a list immediately afterwards
showed the event still standing, which is the proof that the refusal sent no
`DELETE`; the right title returned `outcome: "deleted"`; a second call returned
`outcome: "already_deleted"`, exercising the tombstone path end to end; an
invented id was refused naming the id; and the window came back empty.

`verifiedAt` is untouched, and it is worth saying why it cannot move for this
tool: `conduit capture` runs `readOnly` tools only, so no capture will ever
cover a write. What `verifiedAt` attests is field names learned from a capture,
and a delete has no response body to learn from.
