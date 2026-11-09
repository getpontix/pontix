import { RateLimiter, type AdapterContext } from "@conduit/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import adapter from "../index.js";
import { createEvent, createEventInput, toCreatedEvent } from "./create-event.js";
import { isRealDate, isRealInstant } from "../instant.js";
import type { GcalSession } from "../session.js";
import insertFixture from "../__fixtures__/event-insert.hypothesis.json" with { type: "json" };

/**
 * The fixture is a hypothesis, not a recording — see `__fixtures__/README.md`.
 * What these pin regardless is the contract: what is sent to Google, what the
 * model gets back, and what is refused before anything is sent.
 */
describe("the shared date checks", () => {
  it("reads an instant only when its day exists", () => {
    expect(isRealInstant("2026-11-12T09:00:00+01:00")).toBe(true);
    expect(isRealInstant("2026-02-30T09:00:00Z")).toBe(false);
    expect(isRealInstant("2026-11-12")).toBe(false);
  });

  it("reads a date only when the day exists", () => {
    expect(isRealDate("2026-11-14")).toBe(true);
    expect(isRealDate("2028-02-29")).toBe(true);
    expect(isRealDate("2026-02-30")).toBe(false);
    expect(isRealDate("2026-02-29")).toBe(false);
    expect(isRealDate("2026-11-14T09:00:00Z")).toBe(false);
    expect(isRealDate("14/11/2026")).toBe(false);
  });

  it("refuses a month that does not exist, which only the month check catches", () => {
    // The day check alone passes every one of these: `Date.UTC(2026, 12, 5)` is
    // the 5th of January, and the 5th is what it compares. `isRealDate` never
    // reaches `Date.parse`, so without the month check a 13th month would be
    // posted to Google — and `Date.parse` of it is `NaN`, which compares false
    // against everything, so the ordering check would wave it through too.
    expect(isRealDate("2026-13-05")).toBe(false);
    expect(isRealDate("2026-00-05")).toBe(false);
    expect(isRealInstant("2026-13-05T09:00:00Z")).toBe(false);
  });
});

describe("toCreatedEvent", () => {
  const created = toCreatedEvent(insertFixture);

  it("maps the response into the same shape list_events returns", () => {
    expect(created).toEqual({
      id: "evt-created-0001",
      title: "Dentist",
      start: "2026-11-12T09:00:00+01:00",
      end: "2026-11-12T10:00:00+01:00",
      allDay: false,
      location: "Clinic, Madrid",
      description: "Bring the X-rays.",
      status: "confirmed",
      link: "https://www.google.com/calendar/event?eid=evt-created-0001",
      recurring: false,
    });
  });

  it("returns nothing about other people, whatever Google added on its own", () => {
    // The fixture carries attendees, an organizer, a creator, a conference and a
    // meeting link. None may leave the adapter: returning them would oblige the
    // tool to declare `thirdPartyData` and disappear from the default install.
    expect(Object.keys(created).sort()).toEqual([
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
    const everything = JSON.stringify(created);
    expect(everything).not.toContain("sam@example.test");
    expect(everything).not.toContain("someone@example.test");
    expect(everything).not.toContain("meet.example.test");
    expect(everything).not.toContain("ccc-dddd-eee\"");
  });

  it("fails loudly when the response is not an event", () => {
    expect(() => toCreatedEvent({ eventos: [] })).toThrowError(/Keys received: eventos/);
  });
});

describe("the create_event input", () => {
  const valid = { title: "Dentist", start: "2026-11-12T09:00:00+01:00", end: "2026-11-12T10:00:00+01:00" };

  it("needs a title, a start and an end, and defaults allDay to false", () => {
    expect(createEventInput.parse(valid)).toEqual({ ...valid, allDay: false });
  });

  it("refuses a missing or empty title, because an untitled event made by accident is the worse failure", () => {
    expect(createEventInput.safeParse({ ...valid, title: undefined }).success).toBe(false);
    expect(createEventInput.safeParse({ ...valid, title: "" }).success).toBe(false);
  });

  it("refuses a title that is only whitespace, which is untitled with extra steps", () => {
    // Refused rather than trimmed. Nothing else in this tool rewrites what it
    // was given — the all-day `end` goes out untouched for the same reason — and
    // a value quietly changed on the way through is harder to notice than one
    // that was never accepted.
    expect(createEventInput.safeParse({ ...valid, title: "   " }).success).toBe(false);
    expect(createEventInput.safeParse({ ...valid, title: "\t\n" }).success).toBe(false);
    expect(createEventInput.safeParse({ ...valid, title: " Dentist " }).success).toBe(true);
  });

  it("refuses a missing start or end", () => {
    expect(createEventInput.safeParse({ ...valid, start: undefined }).success).toBe(false);
    expect(createEventInput.safeParse({ ...valid, end: undefined }).success).toBe(false);
  });

  it("has no field for attendees, so a model cannot invite anyone", () => {
    expect(Object.keys(createEventInput.shape).sort()).toEqual([
      "allDay",
      "description",
      "end",
      "location",
      "start",
      "title",
    ]);
  });
});

describe("the create_event tool", () => {
  const context = { credentials: {}, logger: {}, limiter: new RateLimiter(600) } as unknown as AdapterContext;

  function stub(payload: unknown = insertFixture): { session: GcalSession; requestJson: ReturnType<typeof vi.fn> } {
    const requestJson = vi.fn(async () => payload);
    return { session: { http: { requestJson } } as unknown as GcalSession, requestJson };
  }

  async function run(
    given: Record<string, unknown>,
    payload?: unknown,
  ): Promise<{ result: unknown; path: string; options: { method: string; body: Record<string, unknown> }; requestJson: ReturnType<typeof vi.fn> }> {
    const { session, requestJson } = stub(payload);
    const result = await createEvent.execute(session, createEventInput.parse(given), context);
    const [path, options] = requestJson.mock.calls[0] as [string, { method: string; body: Record<string, unknown> }];
    return { result, path, options, requestJson };
  }

  async function refusal(given: Record<string, unknown>): Promise<{ message: string; code: string; called: boolean }> {
    const { session, requestJson } = stub();
    try {
      await createEvent.execute(session, createEventInput.parse(given), context);
    } catch (error) {
      const caught = error as { message: string; code: string };
      return { message: caught.message, code: caught.code, called: requestJson.mock.calls.length > 0 };
    }
    throw new Error("expected the call to be refused");
  }

  const timed = { title: "Dentist", start: "2026-11-12T09:00:00+01:00", end: "2026-11-12T10:00:00+01:00" };
  const allDay = { title: "Conference", start: "2026-11-14", end: "2026-11-16", allDay: true };

  it("is a write, and declares neither third-party data nor a cache", () => {
    expect(createEvent.name).toBe("create_event");
    expect(createEvent.readOnly).toBe(false);
    // Declaring `thirdPartyData` would leave the tool unregistered unless the
    // operator opted in, and no attendee is ever handled here.
    expect(createEvent.thirdPartyData).toBeUndefined();
    expect(createEvent.cacheTtlMs).toBeUndefined();
  });

  it("tells a model what it creates, that nobody is invited, and what the result is", () => {
    expect(createEvent.description).toMatch(/primary/i);
    expect(createEvent.description).toMatch(/does not invite/i);
    expect(createEvent.description).toMatch(/time zone offset/i);
    expect(createEvent.description).toMatch(/gcal_list_events/);
  });

  it("tells a model that an all-day end is exclusive, with the example", () => {
    expect(createEvent.description).toMatch(/exclusive/i);
    expect(createEvent.description).toMatch(/14th and 15th ends on the 16th/);
  });

  it("posts a timed event to the primary calendar", async () => {
    const { path, options } = await run(timed);

    expect(path).toBe("/calendars/primary/events");
    expect(options.method).toBe("POST");
    expect(options.body).toEqual({
      summary: "Dentist",
      start: { dateTime: "2026-11-12T08:00:00.000Z" },
      end: { dateTime: "2026-11-12T09:00:00.000Z" },
    });
  });

  it("re-serialises a timed instant with its seconds, because a model writes 09:00", async () => {
    const { options } = await run({ ...timed, start: "2026-11-12T09:00+01:00", end: "2026-11-12T09:30+01:00" });

    expect(options.body["start"]).toEqual({ dateTime: "2026-11-12T08:00:00.000Z" });
    expect(options.body["end"]).toEqual({ dateTime: "2026-11-12T08:30:00.000Z" });
  });

  it("sends no timeZone, no attendees and no query: the offset carries the zone and the rest are defaults", async () => {
    const { options } = await run({ ...timed, description: "d", location: "l" });
    const sent = JSON.stringify(options);

    expect(sent).not.toContain("timeZone");
    expect(sent).not.toContain("attendees");
    expect(options).not.toHaveProperty("query");
  });

  it("includes description and location when given", async () => {
    const { options } = await run({ ...timed, description: "Bring the X-rays.", location: "Clinic" });

    expect(options.body).toMatchObject({ description: "Bring the X-rays.", location: "Clinic" });
  });

  it("omits description and location entirely when not given, rather than sending null", async () => {
    const { options } = await run(timed);

    expect(Object.keys(options.body).sort()).toEqual(["end", "start", "summary"]);
  });

  it("posts an all-day event with its dates verbatim, the end exclusive and unchanged", async () => {
    const { options } = await run(allDay);

    expect(options.body).toEqual({
      summary: "Conference",
      start: { date: "2026-11-14" },
      end: { date: "2026-11-16" },
    });
  });

  it("accepts a one-day all-day event as the next day, which is how Google spells it", async () => {
    const { options } = await run({ ...allDay, start: "2026-11-14", end: "2026-11-15" });

    expect(options.body["end"]).toEqual({ date: "2026-11-15" });
  });

  it("returns the created event through the event shape", async () => {
    const { result } = await run(timed);

    expect(result).toEqual(toCreatedEvent(insertFixture));
    expect(Object.keys(result as object)).not.toContain("attendees");
    expect(Object.keys(result as object)).not.toContain("organizer");
    expect(Object.keys(result as object)).not.toContain("creator");
    expect(Object.keys(result as object)).not.toContain("conferenceData");
    expect(Object.keys(result as object)).not.toContain("hangoutLink");
  });

  it("refuses a timed event whose start has no time zone offset, naming the field", async () => {
    const out = await refusal({ ...timed, start: "2026-11-12T09:00:00" });

    expect(out.code).toBe("invalid_input");
    expect(out.message).toMatch(/`start`/);
    expect(out.message).toMatch(/offset/);
    expect(out.called).toBe(false);
  });

  it("refuses a timed event whose end has no time zone offset, naming the field", async () => {
    const out = await refusal({ ...timed, end: "2026-11-12T10:00:00" });

    expect(out.message).toMatch(/`end`/);
    expect(out.called).toBe(false);
  });

  it("refuses an impossible instant instead of letting it roll over", async () => {
    const out = await refusal({ ...timed, start: "2026-02-30T09:00:00Z", end: "2026-03-05T09:00:00Z" });

    expect(out.code).toBe("invalid_input");
    expect(out.message).toMatch(/`start`/);
    expect(out.called).toBe(false);
  });

  it("refuses a date given to a timed event, saying what allDay was", async () => {
    const out = await refusal({ ...timed, start: "2026-11-12", end: "2026-11-13" });

    expect(out.message).toMatch(/`start`/);
    expect(out.message).toMatch(/allDay is false/);
    expect(out.called).toBe(false);
  });

  it("refuses an instant given to an all-day event, saying what allDay was", async () => {
    const out = await refusal({ ...allDay, end: "2026-11-16T00:00:00Z" });

    expect(out.message).toMatch(/`end`/);
    expect(out.message).toMatch(/allDay is true/);
    expect(out.called).toBe(false);
  });

  it("refuses an all-day date that does not exist, rather than reading 2026-02-30 as 2 March", async () => {
    const out = await refusal({ ...allDay, start: "2026-02-30", end: "2026-03-05" });

    expect(out.code).toBe("invalid_input");
    expect(out.message).toMatch(/`start`/);
    expect(out.called).toBe(false);
  });

  it("refuses an end that is not after the start", async () => {
    const before = await refusal({ ...timed, end: "2026-11-12T08:00:00+01:00" });
    const equal = await refusal({ ...timed, end: timed.start });

    expect(before.message).toMatch(/after/);
    expect(equal.message).toMatch(/after/);
    expect(before.called || equal.called).toBe(false);
  });

  it("compares instants, not strings, so the same moment in two zones is not later", async () => {
    const out = await refusal({ ...timed, start: "2026-11-12T09:00:00+01:00", end: "2026-11-12T08:00:00Z" });

    expect(out.code).toBe("invalid_input");
  });

  it("refuses a same-day all-day event and points out that the end is exclusive", async () => {
    const out = await refusal({ ...allDay, start: "2026-11-14", end: "2026-11-14" });

    expect(out.code).toBe("invalid_input");
    expect(out.message).toMatch(/exclusive/);
    expect(out.message).toMatch(/2026-11-15/);
    expect(out.called).toBe(false);
  });

  it("refuses an all-day end earlier than the start", async () => {
    const out = await refusal({ ...allDay, start: "2026-11-16", end: "2026-11-14" });

    expect(out.message).toMatch(/exclusive/);
    expect(out.called).toBe(false);
  });
});

describe("create_event when Google answers with a server error", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("sends the insert once, because a 503 can arrive after the event was created", async () => {
    // Through the real session and client, not a stub of `requestJson`: the
    // defect was in how many times `HttpClient` sent a POST, which a stub of
    // the client cannot show. Before core stopped repeating a write, this sent
    // three, and a 503 returned after Google acted left three events behind.
    vi.useFakeTimers();
    const fetchMock = vi.fn(async (url: string) =>
      String(url).startsWith("https://oauth2.googleapis.com/")
        ? new Response(JSON.stringify({ access_token: "access-1", expires_in: 3599 }), { status: 200 })
        : new Response("", { status: 503 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const context = {
      credentials: Object.freeze({ clientId: "id", clientSecret: "secret", refreshToken: "refresh" }),
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      limiter: new RateLimiter(600),
    } as unknown as AdapterContext;
    const session = (await adapter.createSession(context)) as unknown as GcalSession;

    const outcome = createEvent
      .execute(
        session,
        createEventInput.parse({ title: "Dentist", start: "2026-11-12T09:00:00+01:00", end: "2026-11-12T10:00:00+01:00" }),
        context,
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await outcome).toMatchObject({ code: "upstream_unavailable", upstreamStatus: 503 });
    const inserts = fetchMock.mock.calls.filter(([url]) => String(url).includes("/calendars/primary/events"));
    expect(inserts).toHaveLength(1);
  });
});
