import { RateLimiter, type AdapterContext } from "@conduit/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listEvents, listEventsInput, toEventList } from "./list-events.js";
import type { GcalSession } from "../session.js";
import eventsFixture from "../__fixtures__/events.hypothesis.json" with { type: "json" };

/**
 * The fixture is a hypothesis, not a recording — see `__fixtures__/README.md`.
 * What these pin regardless is the contract: what a model receives, what it is
 * never handed, and what the request asks Google for.
 */
describe("toEventList", () => {
  const { events } = toEventList(eventsFixture);

  it("maps a timed event into our own shape", () => {
    expect(events[0]).toEqual({
      id: "evt-timed-0001",
      title: "Padel with Sam",
      // Exactly as Google sent them, offset included: re-zoning an instant on
      // this side would be a guess about where the operator is.
      start: "2026-11-12T18:30:00+01:00",
      end: "2026-11-12T20:00:00+01:00",
      allDay: false,
      location: "Padel Indoor Centre, Madrid",
      description: "Court 3, bring balls.",
      status: "confirmed",
      link: "https://www.google.com/calendar/event?eid=evt-timed-0001",
      recurring: false,
    });
  });

  it("reads an all-day event's dates and says it is all-day", () => {
    expect(events[1]).toMatchObject({ id: "evt-allday-0002", start: "2026-11-14", allDay: true });
  });

  it("reports an all-day event's end exactly as Google sent it, without subtracting a day", () => {
    // `end.date` is exclusive — the day after the last day — which Google's own
    // example implies and its reference does not state. The tool description
    // says so; the value is never adjusted behind the reader's back.
    expect(events[1]?.end).toBe("2026-11-16");
  });

  it("marks an instance of a series as recurring, and nothing else", () => {
    expect(events.map((one) => one.recurring)).toEqual([false, false, true, false]);
  });

  it("reports an absent location and description as null rather than inventing them", () => {
    expect(events[3]).toMatchObject({ location: null, description: null, status: "tentative" });
  });

  it("returns nothing about the other people on an event", () => {
    // The fixture's first event carries attendees, an organizer, a creator, a
    // conference and a meeting link. None may leave the adapter: they are other
    // people's identities, and returning them would oblige the tool to declare
    // `thirdPartyData` and disappear from the default install.
    const everything = JSON.stringify(events);

    expect(everything).not.toContain("sam@example.test");
    expect(everything).not.toContain("Sam Example");
    expect(everything).not.toContain("someone@example.test");
    expect(everything).not.toContain("meet.example.test");
    for (const one of events) {
      expect(Object.keys(one).sort()).toEqual([
        "allDay",
        "description",
        "end",
        "id",
        "link",
        "location",
        "recurring",
        "start",
        "status",
        "title",
      ]);
    }
  });

  it("is not truncated when Google sent no further page", () => {
    expect(toEventList(eventsFixture).truncated).toBe(false);
  });

  it("says so when Google has more, so the model narrows its window instead of trusting a partial answer", () => {
    expect(toEventList({ ...eventsFixture, nextPageToken: "page-2" }).truncated).toBe(true);
  });

  it("answers an empty window with an empty list", () => {
    expect(toEventList({ items: [] })).toEqual({ events: [], truncated: false });
  });

  it("keeps an untitled event, because Google omits `summary` rather than sending an empty one", () => {
    const only = toEventList({
      items: [{ id: "e", start: { date: "2026-11-14" }, end: { date: "2026-11-15" } }],
    }).events[0];

    expect(only).toMatchObject({ id: "e", title: null, allDay: true });
  });

  it("fails loudly when the list is not where it should be", () => {
    expect(() => toEventList({ eventos: [] })).toThrowError(/Keys received: eventos/);
  });

  it("fails loudly when an event has no start, which would otherwise be an event with no time", () => {
    expect(() => toEventList({ items: [{ id: "e", end: { date: "2026-11-15" } }] })).toThrowError(
      /did not match the expected shape/,
    );
  });

  it("names the keys it saw but never the values, which are personal data", () => {
    let message = "";
    try {
      toEventList({ items: [{ summary: "Divorce lawyer", location: "Calle Falsa 123" }] });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain("summary");
    expect(message).not.toContain("Divorce lawyer");
    expect(message).not.toContain("Calle Falsa 123");
  });
});

describe("the list_events input", () => {
  it("needs nothing: both ends of the window have a default", () => {
    expect(listEventsInput.parse({})).toEqual({ maxResults: 50 });
  });

  it("accepts an instant with an offset, or with Z, with or without seconds", () => {
    for (const from of [
      "2026-11-12T09:00:00Z",
      "2026-11-12T09:00:00+01:00",
      "2026-11-12T09:00-05:00",
      "2026-11-12T09:00:00.500Z",
    ]) {
      expect(listEventsInput.safeParse({ from }).success, from).toBe(true);
    }
  });

  it("rejects what Google would refuse or silently misread", () => {
    for (const from of [
      // No offset: Google requires one, and guessing the operator's zone is
      // exactly the error the requirement exists to prevent.
      "2026-11-12T09:00:00",
      // A date is not an instant.
      "2026-11-12",
      "tomorrow",
      "",
      // `Date.parse` rolls this over to the 2nd of March, so the window would
      // silently be somebody else's.
      "2026-02-30T09:00:00Z",
      "2026-11-12T25:00:00Z",
    ]) {
      expect(listEventsInput.safeParse({ from }).success, from).toBe(false);
      expect(listEventsInput.safeParse({ to: from }).success, from).toBe(false);
    }
  });

  it("caps maxResults at 250 and refuses 0, a whole page being far more than a model's context wants", () => {
    expect(listEventsInput.safeParse({ maxResults: 250 }).success).toBe(true);
    expect(listEventsInput.safeParse({ maxResults: 251 }).success).toBe(false);
    expect(listEventsInput.safeParse({ maxResults: 0 }).success).toBe(false);
    expect(listEventsInput.safeParse({ maxResults: 1.5 }).success).toBe(false);
  });
});

describe("the list_events tool", () => {
  const NOW = new Date("2026-11-10T12:00:00.000Z");

  afterEach(() => {
    vi.useRealTimers();
  });

  function session(payload: unknown = { items: [] }): { session: GcalSession; requestJson: ReturnType<typeof vi.fn> } {
    const requestJson = vi.fn(async () => payload);
    return { session: { http: { requestJson } } as unknown as GcalSession, requestJson };
  }

  const context = { credentials: {}, logger: {}, limiter: new RateLimiter(600) } as unknown as AdapterContext;

  async function run(
    given: Record<string, unknown>,
    payload?: unknown,
  ): Promise<{ result: unknown; query: Record<string, unknown>; path: unknown; requestJson: ReturnType<typeof vi.fn> }> {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const { session: stubbed, requestJson } = session(payload);
    const result = await listEvents.execute(stubbed, listEventsInput.parse(given), context);
    const [path, options] = requestJson.mock.calls[0] as [string, { query: Record<string, unknown> }];
    return { result, query: options.query, path, requestJson };
  }

  it("is read-only, and declares neither third-party data nor a cache", () => {
    expect(listEvents.name).toBe("list_events");
    expect(listEvents.readOnly).toBe(true);
    // Declaring `thirdPartyData` would leave the tool unregistered unless the
    // operator opted in, in exchange for fields nobody asked for.
    expect(listEvents.thirdPartyData).toBeUndefined();
    // A cache would hide an event `gcal_create_event` had just made.
    expect(listEvents.cacheTtlMs).toBeUndefined();
  });

  it("tells a model that the window selects events that overlap it", () => {
    // The thing a model gets wrong: `timeMin` bounds an event's END and
    // `timeMax` its START, so an event already under way is returned.
    expect(listEvents.description).toMatch(/overlap/i);
    expect(listEvents.description).toMatch(/already (under way|in progress|started)/i);
  });

  it("tells a model that an all-day event's end date is exclusive", () => {
    expect(listEvents.description).toMatch(/all-day/i);
    expect(listEvents.description).toMatch(/exclusive/i);
  });

  it("asks for the primary calendar, expanded and in order", async () => {
    const { path, query } = await run({});

    expect(path).toBe("/calendars/primary/events");
    // `orderBy=startTime` is only legal with `singleEvents=true`; both are fixed
    // because a model asking what is on a calendar wants ordered instances.
    expect(query).toMatchObject({ singleEvents: true, orderBy: "startTime" });
  });

  it("defaults to the next seven days from now", async () => {
    const { query } = await run({});

    expect(query["timeMin"]).toBe("2026-11-10T12:00:00.000Z");
    expect(query["timeMax"]).toBe("2026-11-17T12:00:00.000Z");
  });

  it("starts from now when only an end is given", async () => {
    const { query } = await run({ to: "2026-11-11T12:00:00Z" });

    expect(query["timeMin"]).toBe("2026-11-10T12:00:00.000Z");
    expect(query["timeMax"]).toBe("2026-11-11T12:00:00.000Z");
  });

  it("ends seven days after the start when only a start is given", async () => {
    const { query } = await run({ from: "2026-12-01T00:00:00Z" });

    expect(query["timeMin"]).toBe("2026-12-01T00:00:00.000Z");
    expect(query["timeMax"]).toBe("2026-12-08T00:00:00.000Z");
  });

  it("sends an instant Google will accept: full seconds, normalised to UTC", async () => {
    // RFC 3339 requires seconds, and a model will happily write `09:00`.
    const { query } = await run({ from: "2026-11-12T09:00+01:00", to: "2026-11-12T18:00+01:00" });

    expect(query["timeMin"]).toBe("2026-11-12T08:00:00.000Z");
    expect(query["timeMax"]).toBe("2026-11-12T17:00:00.000Z");
  });

  it("asks for 50 events by default and passes a smaller request through", async () => {
    expect((await run({})).query["maxResults"]).toBe(50);
    expect((await run({ maxResults: 5 })).query["maxResults"]).toBe(5);
  });

  it("does not follow pagination: one request, whatever the response says", async () => {
    const { requestJson, result } = await run({}, { ...eventsFixture, nextPageToken: "page-2" });

    expect(requestJson).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ truncated: true });
  });

  it("returns the mapped events", async () => {
    const { result } = await run({}, eventsFixture);

    expect((result as { events: unknown[] }).events).toHaveLength(4);
  });

  it("refuses a window that ends before it starts, without calling Google", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const { session: stubbed, requestJson } = session();

    await expect(
      listEvents.execute(
        stubbed,
        listEventsInput.parse({ from: "2026-11-12T10:00:00Z", to: "2026-11-12T09:00:00Z" }),
        context,
      ),
    ).rejects.toMatchObject({ code: "invalid_input", message: expect.stringMatching(/earlier than/) });
    expect(requestJson).not.toHaveBeenCalled();
  });

  it("refuses an empty window too, since Google requires `from` to be earlier", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const { session: stubbed } = session();

    await expect(
      listEvents.execute(
        stubbed,
        listEventsInput.parse({ from: "2026-11-12T10:00:00Z", to: "2026-11-12T10:00:00Z" }),
        context,
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("refuses an end in the past when the start defaulted to now, and says which end was the problem", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const { session: stubbed } = session();

    await expect(
      listEvents.execute(stubbed, listEventsInput.parse({ to: "2026-11-01T00:00:00Z" }), context),
    ).rejects.toMatchObject({ code: "invalid_input", message: expect.stringMatching(/now/) });
  });
});
