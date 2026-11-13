import { ConduitError, RateLimiter, type AdapterContext } from "@conduit/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import adapter from "../index.js";
import { deleteEvent, deleteEventInput } from "./delete-event.js";
import type { GcalSession } from "../session.js";

/**
 * What these pin is the guard: nothing is sent to Google until the event has
 * been read and its title matches, and every surprise on that read ends in a
 * refusal rather than a delete.
 */
describe("the delete_event input", () => {
  const valid = { id: "evt-1", title: "Dentist" };

  it("needs both an id and a title", () => {
    expect(deleteEventInput.parse(valid)).toEqual(valid);
    expect(deleteEventInput.safeParse({ title: "Dentist" }).success).toBe(false);
    expect(deleteEventInput.safeParse({ id: "evt-1" }).success).toBe(false);
  });

  it("trims the id and refuses an empty one", () => {
    expect(deleteEventInput.parse({ ...valid, id: "  evt-1  " }).id).toBe("evt-1");
    expect(deleteEventInput.safeParse({ ...valid, id: "   " }).success).toBe(false);
  });

  it("refuses an empty or whitespace-only title, and keeps a real one exactly as given", () => {
    expect(deleteEventInput.safeParse({ ...valid, title: "" }).success).toBe(false);
    expect(deleteEventInput.safeParse({ ...valid, title: "  \t" }).success).toBe(false);
    expect(deleteEventInput.parse({ ...valid, title: " Dentist " }).title).toBe(" Dentist ");
  });

  it("describes the title as a safety confirmation that must match exactly", () => {
    const title = deleteEventInput.shape.title.description ?? "";
    expect(title).toMatch(/safety confirmation/i);
    expect(title).toMatch(/exactly/i);
  });
});

describe("the delete_event tool", () => {
  const context = { credentials: {}, logger: {}, limiter: new RateLimiter(600) } as unknown as AdapterContext;
  const live = { id: "evt-1", status: "confirmed", summary: "Dentist", start: { dateTime: "2026-11-12T09:00:00+01:00" } };

  function stub(read: () => Promise<unknown> | unknown = () => live): {
    session: GcalSession;
    requestJson: ReturnType<typeof vi.fn>;
    request: ReturnType<typeof vi.fn>;
  } {
    const requestJson = vi.fn(async () => read());
    const request = vi.fn(async () => new Response(null, { status: 204 }));
    return { session: { http: { requestJson, request } } as unknown as GcalSession, requestJson, request };
  }

  async function run(given: Record<string, unknown>, read?: () => Promise<unknown> | unknown) {
    const harness = stub(read);
    const result = await deleteEvent.execute(harness.session, deleteEventInput.parse(given), context);
    return { result, ...harness };
  }

  async function refusal(given: Record<string, unknown>, read?: () => Promise<unknown> | unknown) {
    const harness = stub(read);
    try {
      await deleteEvent.execute(harness.session, deleteEventInput.parse(given), context);
    } catch (error) {
      const caught = error as { message: string; code: string };
      return { message: caught.message, code: caught.code, ...harness };
    }
    throw new Error("expected the call to be refused");
  }

  it("is a write, and declares neither third-party data nor a cache", () => {
    expect(deleteEvent.name).toBe("delete_event");
    expect(deleteEvent.readOnly).toBe(false);
    expect(deleteEvent.thirdPartyData).toBeUndefined();
    expect(deleteEvent.cacheTtlMs).toBeUndefined();
  });

  it("tells a model that the title is a confirmation and what the outcomes are", () => {
    expect(deleteEvent.description).toMatch(/safety confirmation/i);
    expect(deleteEvent.description).toMatch(/already_deleted/);
    expect(deleteEvent.description).toMatch(/outcome_unknown/);
  });

  it("reads the event, then sends exactly one DELETE to its path", async () => {
    const { result, requestJson, request } = await run({ id: "evt-1", title: "Dentist" });

    expect(requestJson).toHaveBeenCalledTimes(1);
    expect(requestJson.mock.calls[0]?.[0]).toBe("/calendars/primary/events/evt-1");
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]).toEqual(["/calendars/primary/events/evt-1", { method: "DELETE" }]);
    expect(result).toEqual({ id: "evt-1", title: "Dentist", outcome: "deleted" });
  });

  it("sends NO delete when the title differs, and names both titles", async () => {
    const out = await refusal({ id: "evt-1", title: "Dentist appointment" });

    expect(out.code).toBe("invalid_input");
    expect(out.message).toContain('"Dentist appointment"');
    expect(out.message).toContain('"Dentist"');
    expect(out.request).not.toHaveBeenCalled();
  });

  it("compares exactly: a different case or a trailing space is a different title", async () => {
    const lower = await refusal({ id: "evt-1", title: "dentist" });
    const spaced = await refusal({ id: "evt-1", title: "Dentist " });

    expect(lower.request).not.toHaveBeenCalled();
    expect(spaced.request).not.toHaveBeenCalled();
  });

  it("refuses an untitled event rather than deleting it, because no title can confirm it", async () => {
    const out = await refusal({ id: "evt-1", title: "Dentist" }, () => ({ id: "evt-1", status: "confirmed" }));

    expect(out.message).toMatch(/untitled/);
    expect(out.request).not.toHaveBeenCalled();
  });

  it("refuses when the summary is not a string, because a surprise must not become a delete", async () => {
    const out = await refusal({ id: "evt-1", title: "Dentist" }, () => ({ status: "confirmed", summary: 7 }));

    expect(out.code).toBe("invalid_input");
    expect(out.request).not.toHaveBeenCalled();
  });

  it("stops with upstream_changed when the read is not an event, and sends no delete", async () => {
    for (const odd of [null, "text", [], 3]) {
      const out = await refusal({ id: "evt-1", title: "Dentist" }, () => odd);
      expect(out.code).toBe("upstream_changed");
      expect(out.request).not.toHaveBeenCalled();
    }
  });

  it("reports an already-cancelled event as already_deleted and sends no delete", async () => {
    const { result, request } = await run({ id: "evt-1", title: "Dentist" }, () => ({
      id: "evt-1",
      status: "cancelled",
      summary: "Dentist",
    }));

    expect(result).toEqual({ id: "evt-1", title: "Dentist", outcome: "already_deleted" });
    expect(request).not.toHaveBeenCalled();
  });

  it("refuses a cancelled event that cannot be confirmed, rather than claiming it was the right one", async () => {
    // A tombstone stripped of its `summary` is the cost of checking the title
    // first. The event is gone, but which event it was cannot be confirmed, so
    // the answer says exactly that instead of reporting a success it did not
    // establish. A real tombstone keeps its `summary`, measured 2026-11-11.
    const out = await refusal({ id: "evt-1", title: "Dentist" }, () => ({ status: "cancelled" }));

    expect(out.code).toBe("invalid_input");
    expect(out.message).toContain("already been deleted and kept no title");
    expect(out.request).not.toHaveBeenCalled();
    // The point of reading raw: a mapper would have thrown on this payload.
    expect(out.code).not.toBe("upstream_changed");
  });

  it("refuses when a mistyped id lands on somebody else's cancelled event", async () => {
    // The reason the title is checked before the status. Reporting
    // `already_deleted` here would tell the caller their event is gone while it
    // is still on the calendar, which is the one failure this guard exists to
    // prevent. Nothing is destroyed either way; the lie is the damage.
    const out = await refusal({ id: "evt-9", title: "Dentist" }, () => ({
      id: "evt-9",
      status: "cancelled",
      summary: "Some other thing, deleted last week",
    }));

    expect(out.code).toBe("invalid_input");
    expect(out.message).toContain("Dentist");
    expect(out.message).toContain("Some other thing, deleted last week");
    expect(out.request).not.toHaveBeenCalled();
  });

  it("turns a 404 on the read into invalid_input naming the id", async () => {
    const out = await refusal({ id: "nope", title: "Dentist" }, () => {
      throw new ConduitError("upstream_unavailable", "Upstream responded 404", {
        adapterId: "gcal",
        upstreamStatus: 404,
      });
    });

    expect(out.code).toBe("invalid_input");
    expect(out.message).toContain('"nope"');
    expect(out.message).toMatch(/nothing was deleted/);
    expect(out.request).not.toHaveBeenCalled();
  });

  it("lets every other failure on the read through unchanged", async () => {
    const original = new ConduitError("upstream_unavailable", "Upstream responded 500", {
      adapterId: "gcal",
      upstreamStatus: 500,
    });
    const harness = stub(() => {
      throw original;
    });

    await expect(
      deleteEvent.execute(harness.session, deleteEventInput.parse({ id: "evt-1", title: "Dentist" }), context),
    ).rejects.toBe(original);
    expect(harness.request).not.toHaveBeenCalled();
  });

  it("encodes the id into the path, so `..` and `?` cannot escape it", async () => {
    const id = "../calendars/other/events/x?sendUpdates=all";
    const encoded = encodeURIComponent(id);
    const { requestJson, request } = await run({ id, title: "Dentist" });

    expect(requestJson.mock.calls[0]?.[0]).toBe(`/calendars/primary/events/${encoded}`);
    expect(request.mock.calls[0]?.[0]).toBe(`/calendars/primary/events/${encoded}`);
    expect(encoded).not.toMatch(/[/?]/);
  });
});

describe("delete_event against the real client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function sessionWith(fetchMock: ReturnType<typeof vi.fn>) {
    vi.stubGlobal("fetch", fetchMock);
    const context = {
      credentials: Object.freeze({ clientId: "id", clientSecret: "secret", refreshToken: "refresh" }),
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      limiter: new RateLimiter(600),
    } as unknown as AdapterContext;
    return { context, session: (await adapter.createSession(context)) as unknown as GcalSession };
  }

  const token = () => new Response(JSON.stringify({ access_token: "access-1", expires_in: 3599 }), { status: 200 });
  const isToken = (url: unknown) => String(url).startsWith("https://oauth2.googleapis.com/");
  const eventBody = () => new Response(JSON.stringify({ id: "evt-1", status: "confirmed", summary: "Dentist" }), { status: 200 });

  it("accepts Google's empty 204 without raising upstream_changed", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
      isToken(url) ? token() : init?.method === "DELETE" ? new Response(null, { status: 204 }) : eventBody(),
    );
    const { context, session } = await sessionWith(fetchMock);

    const result = await deleteEvent.execute(session, deleteEventInput.parse({ id: "evt-1", title: "Dentist" }), context);

    expect(result).toEqual({ id: "evt-1", title: "Dentist", outcome: "deleted" });
  });

  it("sends the DELETE once when Google answers 503, because it can arrive after the delete landed", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
      isToken(url) ? token() : init?.method === "DELETE" ? new Response("", { status: 503 }) : eventBody(),
    );
    const { context, session } = await sessionWith(fetchMock);

    const outcome = deleteEvent
      .execute(session, deleteEventInput.parse({ id: "evt-1", title: "Dentist" }), context)
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await outcome).toMatchObject({ code: "outcome_unknown", upstreamStatus: 503 });
    const deletes = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "DELETE");
    expect(deletes).toHaveLength(1);
  });
});
