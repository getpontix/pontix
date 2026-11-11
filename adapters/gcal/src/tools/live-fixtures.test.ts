import { describe, expect, it } from "vitest";
import { toCreatedEvent } from "./create-event.js";
import { toEventList } from "./list-events.js";
import eventsLive from "../__fixtures__/events.live.json" with { type: "json" };
import insertLive from "../__fixtures__/event-insert.live.json" with { type: "json" };

/**
 * These run the real mappers over two RECORDINGS, not over the invented
 * `*.hypothesis.json` files the neighbouring tests use. See
 * `__fixtures__/README.md` for what each kind is for.
 *
 * What a recording can and cannot prove is narrow on purpose. It was taken on
 * 2026-11-11 from one account, one calendar, one window and one time zone
 * (`Europe/Madrid`), through the query `list-events.ts` sends and the body
 * `create-event.ts` sends. It holds three timed or all-day events and no
 * recurring or tentative one, so those paths are still covered only by the
 * invented fixtures. Nothing below depends on `reminders`, which differs per
 * event and which no mapper reads.
 */
describe("toEventList over a real events.list response", () => {
  const { events, truncated } = toEventList(eventsLive);

  it("maps the three recorded events, in the order Google sent them", () => {
    // An invented fixture proves the mapper reads the shape its author
    // expected. This proves it reads the shape Google actually sent.
    expect(events).toHaveLength(3);
    expect(events.map((one) => ({ start: one.start, end: one.end, allDay: one.allDay, status: one.status }))).toEqual([
      { start: "2026-11-12T09:00:00+01:00", end: "2026-11-12T09:30:00+01:00", allDay: false, status: "confirmed" },
      { start: "2026-11-13T15:00:00+01:00", end: "2026-11-13T16:00:00+01:00", allDay: false, status: "confirmed" },
      { start: "2026-11-14", end: "2026-11-15", allDay: true, status: "confirmed" },
    ]);
    for (const one of events) {
      // Google's `htmlLink` is passed on as sent. The recording's `eid` was
      // rebuilt during scrubbing, so only its shape is asserted.
      expect(one.link).toMatch(/^https:\/\/www\.google\.com\/calendar\/event\?eid=/);
    }
  });

  it("is not truncated, because a real single-page response carries no nextPageToken", () => {
    // The hypothesis fixture also lacks the key, but that was a choice made by
    // its author. Here the absence is what Google really sent for this query.
    expect(Object.keys(eventsLive)).not.toContain("nextPageToken");
    expect(truncated).toBe(false);
  });

  it("reports the offset-bearing dateTime and ignores the timeZone sibling Google adds", () => {
    // The recording proves `start.timeZone` and `end.timeZone` really are sent
    // next to `dateTime`; `mappers.json` reads only `dateTime`, as text.
    const first = eventsLive.items[0];
    expect(first?.start).toHaveProperty("timeZone", "Europe/Madrid");
    expect(first?.end).toHaveProperty("timeZone", "Europe/Madrid");

    expect(events[0]?.start).toBe("2026-11-12T09:00:00+01:00");
    expect(events[1]?.end).toBe("2026-11-13T16:00:00+01:00");
    expect(JSON.stringify(events)).not.toContain("Europe/Madrid");
  });

  it("maps an all-day event, whose start and end carry a date and no dateTime", () => {
    // The recording proves the all-day shape is `{ date }` alone, which is what
    // the `or` rule and the `allDay` `present` rule rest on.
    const allDay = eventsLive.items[2];
    expect(allDay?.start).toEqual({ date: "2026-11-14" });
    expect(allDay?.end).toEqual({ date: "2026-11-15" });

    expect(events[2]).toMatchObject({ allDay: true, start: "2026-11-14", end: "2026-11-15" });
  });

  it("maps null for a description and a location Google omitted rather than sent as null", () => {
    // The most valuable case here. The recorded all-day event has NO
    // `description` key and NO `location` key at all: Google omits an unset
    // field rather than sending null. An invented fixture can only hold the
    // author's guess about that; this holds Google's behaviour.
    const allDay = eventsLive.items[2] as Record<string, unknown>;
    expect(Object.keys(allDay)).not.toContain("description");
    expect(Object.keys(allDay)).not.toContain("location");

    expect(events[2]).toMatchObject({ description: null, location: null });
  });

  it("keeps the description and location of the timed events that have them", () => {
    expect(events[0]).toMatchObject({ description: "Creado por conduit via MCP. Borrable.", location: "Ninguno" });
  });

  it("marks none of the recorded events as recurring, because none was", () => {
    // Absence is the correct answer for this window, not a gap in the mapper.
    // The recurring path is still covered only by the invented fixture.
    expect(events.map((one) => one.recurring)).toEqual([false, false, false]);
  });

  it("returns nothing about the owner, though Google sent a creator and an organizer on every event", () => {
    for (const raw of eventsLive.items) {
      expect(raw).toHaveProperty("creator");
      expect(raw).toHaveProperty("organizer");
    }
    expect(JSON.stringify(events)).not.toContain("owner@example.test");
    for (const one of events) {
      expect(Object.keys(one)).not.toContain("creator");
      expect(Object.keys(one)).not.toContain("organizer");
    }
  });
});

describe("toCreatedEvent over a real events.insert response", () => {
  const created = toCreatedEvent(insertLive);

  it("maps the response through the event shape", () => {
    expect(created).toMatchObject({
      id: "gefahdnva6u9693g6a1vd9ievg",
      title: "conduit — captura de referencia",
      start: "2026-11-13T15:00:00+01:00",
      end: "2026-11-13T16:00:00+01:00",
      allDay: false,
      location: "Sin ubicacion",
      status: "confirmed",
      recurring: false,
    });
  });

  it("has no creator and no organizer in its result, though the recording proves Google filled both in", () => {
    // An invented fixture asserts the mapper drops what the author put there.
    // This proves Google really does send both on an insert response, and that
    // neither survives.
    expect(insertLive).toHaveProperty("creator");
    expect(insertLive).toHaveProperty("organizer");

    const keys = Object.keys(created);
    expect(keys).not.toContain("creator");
    expect(keys).not.toContain("organizer");
    expect(JSON.stringify(created)).not.toContain("owner@example.test");
  });

  it("carries the same key set as a list item, and maps to the same event", () => {
    // The recorded insert response is the same event as the list's second item.
    // Neither carried `hangoutLink` or `conferenceData`: the request asked for
    // no conference and the calendar's defaults added none. That is not proof
    // Google never adds them.
    const listed = eventsLive.items[1] as Record<string, unknown>;
    expect(Object.keys(insertLive).sort()).toEqual(Object.keys(listed).sort());
    expect(Object.keys(insertLive)).not.toContain("hangoutLink");
    expect(Object.keys(insertLive)).not.toContain("conferenceData");

    expect(created).toEqual(toEventList(eventsLive).events[1]);
  });
});
