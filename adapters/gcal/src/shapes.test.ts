import { describe, expect, it } from "vitest";
import { event, eventList } from "./shapes.js";

/**
 * What the tools promise, independent of where a mapper reads it from. The
 * mapping itself is pinned beside the tool that uses it.
 */
describe("the event shape", () => {
  const complete = {
    id: "e1",
    title: "Padel",
    start: "2026-11-12T18:30:00+01:00",
    end: "2026-11-12T20:00:00+01:00",
    allDay: false,
    location: null,
    description: null,
    status: "confirmed",
    link: "https://example.test/e1",
    recurring: false,
  };

  it("strips what it does not promise, so another person's identity cannot ride along", () => {
    // `parse` drops unknown keys. That is the second wall behind the mapper: a
    // mapper edited to read `attendees` still could not put them in a result.
    const parsed = event.parse({
      ...complete,
      attendees: [{ email: "sam@example.test" }],
      organizer: { email: "sam@example.test" },
    });

    expect(Object.keys(parsed).sort()).toEqual(Object.keys(complete).sort());
  });

  it("insists on knowing whether an event is all-day and whether it repeats", () => {
    // A model that guesses either is wrong in a way it cannot see: it would
    // read "2026-11-15" as a midnight, or move one instance as if it were all.
    expect(() => event.parse({ ...complete, allDay: undefined })).toThrow();
    expect(() => event.parse({ ...complete, recurring: undefined })).toThrow();
  });

  it("insists on a boolean truncation flag on the list", () => {
    expect(() => eventList.parse({ events: [] })).toThrow();
    expect(eventList.parse({ events: [], truncated: false })).toEqual({ events: [], truncated: false });
  });
});
