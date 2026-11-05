import { describe, expect, it, vi } from "vitest";
import { searchActivities, searchActivitiesInput, toActivityList } from "./search-activities.js";
import type { DuinSession } from "../session.js";

/**
 * The keys are the ones the capture recorded; the values are invented. The row
 * is deliberately fat, because that is what a catalogue row is made of and what
 * the summary has to leave behind.
 */
const row = (id: number | string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  activityId: id,
  name: { es: `Press banca ${id}`, en: `Bench press ${id}` },
  description: { es: "Tumbado en el banco", en: "Lie on the bench" },
  synonyms: { es: ["press de pecho"] },
  category: "FREE_WEIGHTS",
  difficulty: "MEDIUM",
  met: 5,
  muscleMapping: { chest: 80 },
  images: ["https://activity-library.cdn.egym.com/images/1/preview.jpeg"],
  videos: ["https://activity-library.cdn.egym.com/images/1/video.mp4"],
  equipmentsV2: [{ equipmentType: "BENCH", isEgymMachine: false }],
  ...overrides,
});

const envelope = (items: unknown[], rest: Record<string, unknown> = {}): Record<string, unknown> => ({
  count: 1200,
  page: 0,
  items,
  nextPageToken: "tok-1",
  categories: [{ anything: "unrecorded" }],
  ...rest,
});

const ask = (page = 0, limit = 20): { page: number; limit: number } => ({ page, limit });

describe("toActivityList", () => {
  it("summarises a row without the fat the catalogue carries", () => {
    const list = toActivityList(envelope([row(581)]), ask());

    expect(list.activities).toEqual([
      { id: "581", name: "Press banca 581", category: "FREE_WEIGHTS", difficulty: "MEDIUM", met: 5 },
    ]);
    const out = JSON.stringify(list);
    for (const leaked of [
      "Bench press",
      "Tumbado",
      "press de pecho",
      "muscleMapping",
      "videos",
      "equipmentsV2",
      "cdn.egym.com",
      "unrecorded",
      "tok-1",
    ]) {
      expect(out).not.toContain(leaked);
    }
  });

  it("reads the localized name, and a plain-string name as well", () => {
    const list = toActivityList(
      envelope([row(1), row(2, { name: "Plain name" }), row(3, { name: { en: "English only" } })]),
      ask(),
    );

    expect(list.activities.map((a) => a.name)).toEqual(["Press banca 1", "Plain name", "English only"]);
  });

  it("stringifies the integer activityId", () => {
    expect(toActivityList(envelope([row(581)]), ask()).activities[0]?.id).toBe("581");
  });

  it("keeps the row's own category as the service says it, whatever the filter was", () => {
    // The search filter and the row field are two vocabularies; the row must
    // come back as `FREE_WEIGHTS`, not be rewritten to what was asked.
    expect(toActivityList(envelope([row(1, { category: "EGYM_MACHINE" })]), ask()).activities[0]?.category).toBe(
      "EGYM_MACHINE",
    );
  });

  it("reports the total as null, not as the page size, when the response carries no count", () => {
    const { count: _count, ...noCount } = envelope([row(1), row(2)]);

    const list = toActivityList(noCount, ask());

    expect(list.total).toBeNull();
    expect(list.returned).toBe(2);
  });

  it("takes the total from the service's count", () => {
    expect(toActivityList(envelope([row(1)], { count: 1234 }), ask()).total).toBe(1234);
  });

  it("echoes the service's page, not the one asked for", () => {
    expect(toActivityList(envelope([row(1)], { page: 4 }), ask(2)).page).toBe(4);
  });

  it("falls back to the requested page when the response carries none", () => {
    const { page: _page, ...noPage } = envelope([row(1)]);

    expect(toActivityList(noPage, ask(3)).page).toBe(3);
  });

  it("says there is more when the service sends a next-page token", () => {
    // The count alone would say there is nothing more: 1 * 20 >= 5.
    expect(toActivityList(envelope([row(1)], { count: 5, nextPageToken: "tok" }), ask()).hasMore).toBe(true);
  });

  it("says there is more from the count alone when no token came", () => {
    // The token key renamed upstream: pagination must not stop dead.
    const { nextPageToken: _token, ...noToken } = envelope([row(1)], { count: 41 });

    expect(toActivityList(noToken, ask(0, 20)).hasMore).toBe(true);
    expect(toActivityList({ ...noToken, page: 1 }, ask(1, 20)).hasMore).toBe(true);
  });

  it("treats an empty token as no token", () => {
    expect(toActivityList(envelope([row(1)], { count: 5, nextPageToken: "" }), ask()).hasMore).toBe(false);
  });

  it("says there is no more when neither the token nor the count does", () => {
    const { nextPageToken: _token, ...noToken } = envelope([row(1)], { count: 40, page: 1 });

    // 2 pages of 20 reach exactly 40: nothing left.
    expect(toActivityList(noToken, ask(1, 20)).hasMore).toBe(false);
    // No token and no count: nothing to say there is more.
    const { count: _count, ...bare } = noToken;
    expect(toActivityList(bare, ask()).hasMore).toBe(false);
  });

  it("does not expose the token, the categories or the envelope's own names", () => {
    expect(Object.keys(toActivityList(envelope([row(1)]), ask())).sort()).toEqual([
      "activities",
      "hasMore",
      "page",
      "returned",
      "total",
    ]);
  });

  it("reports an empty page as such", () => {
    expect(toActivityList(envelope([], { count: 0, nextPageToken: null }), ask())).toMatchObject({
      returned: 0,
      total: 0,
      hasMore: false,
      activities: [],
    });
  });

  it("fails loudly, naming keys and no values, when the response is not a list", () => {
    expect(() => toActivityList({ message: "secret-value" }, ask())).toThrowError(/Keys received: message/);
    expect(() => toActivityList({ message: "secret-value" }, ask())).not.toThrowError(/secret-value/);
  });

  it("fails the whole call when one row is unreadable, rather than returning the rest", () => {
    // Deliberate; see `toPlanList`.
    const items = [row(1), { name: "no id" }, row(3)];

    expect(() => toActivityList(envelope(items), ask())).toThrowError(/Keys received: name/);
  });
});

describe("searchActivitiesInput", () => {
  it("defaults to the first page of 20 and caps the limit at 50", () => {
    expect(searchActivitiesInput.parse({})).toMatchObject({ page: 0, limit: 20 });
    expect(searchActivitiesInput.parse({ limit: 50 }).limit).toBe(50);
    expect(() => searchActivitiesInput.parse({ limit: 51 })).toThrow();
    expect(() => searchActivitiesInput.parse({ limit: 0 })).toThrow();
  });

  it("accepts only whole, non-negative pages", () => {
    expect(searchActivitiesInput.parse({ page: 7 }).page).toBe(7);
    expect(() => searchActivitiesInput.parse({ page: -1 })).toThrow();
    expect(() => searchActivitiesInput.parse({ page: 1.5 })).toThrow();
  });

  it("trims the name and caps it at 100 characters", () => {
    expect(searchActivitiesInput.parse({ name: "  press  " }).name).toBe("press");
    expect(searchActivitiesInput.parse({ name: "a".repeat(100) }).name).toHaveLength(100);
    expect(() => searchActivitiesInput.parse({ name: "a".repeat(101) })).toThrow();
    // The cap applies to what is sent, so padding does not count against it.
    expect(searchActivitiesInput.parse({ name: ` ${"a".repeat(100)} ` }).name).toHaveLength(100);
  });

  it("accepts only the four kinds the search filters by, not a row's category", () => {
    expect(searchActivitiesInput.parse({ category: "FITNESS_CLASS" }).category).toBe("FITNESS_CLASS");
    expect(() => searchActivitiesInput.parse({ category: "FREE_WEIGHTS" })).toThrow();
  });
});

describe("search_activities", () => {
  function session(payload: unknown): { session: DuinSession; requestJson: ReturnType<typeof vi.fn> } {
    const requestJson = vi.fn().mockResolvedValue(payload);
    const fake = {
      egymHttp: { requestJson },
      auth: { token: vi.fn().mockResolvedValue({ gymLocationId: "club-9" }) },
    } as unknown as DuinSession;
    return { session: fake, requestJson };
  }

  it("forwards the name, category, page and page size at the member's own gym, and returns what the mapping produced", async () => {
    const payload = envelope([row(581), row(582)], { page: 2, count: 1200 });
    const { session: fake, requestJson } = session(payload);
    const input = searchActivitiesInput.parse({ name: " press ", category: "STRENGTH", page: 2, limit: 30 });

    const result = await searchActivities.execute(fake, input, {} as never);

    expect(requestJson).toHaveBeenCalledWith("/mwa/api/workouts/v2.0/activities", {
      query: {
        gymLocationId: "club-9",
        locale: "es-ES",
        name: "press",
        category: "STRENGTH",
        page: 2,
        pageSize: 30,
      },
    });
    expect(result).toEqual(toActivityList(payload, { page: 2, limit: 30 }));
    expect(result).toMatchObject({ page: 2, total: 1200, returned: 2, hasMore: true });
  });

  it("leaves the name and category out of the request when they were not given", async () => {
    const { session: fake, requestJson } = session(envelope([]));

    await searchActivities.execute(fake, searchActivitiesInput.parse({}), {} as never);

    const query = requestJson.mock.calls[0]?.[1].query as Record<string, unknown>;
    expect(query["name"]).toBeUndefined();
    expect(query["category"]).toBeUndefined();
    expect(query).toMatchObject({ page: 0, pageSize: 20 });
  });

  it("is read-only, declares no third-party data and caches for an hour", () => {
    expect(searchActivities.readOnly).toBe(true);
    expect(searchActivities.thirdPartyData).toBeUndefined();
    expect(searchActivities.cacheTtlMs).toBe(3_600_000);
  });

  it("says in both languages that the catalogue is not the gym's inventory and that the two categories differ", () => {
    for (const text of [searchActivities.description, searchActivities.descriptions?.["es"] ?? ""]) {
      expect(text).toMatch(/inventory|inventario/);
      expect(text).toContain("FREE_WEIGHTS");
      expect(text).toContain("STRENGTH");
    }
  });
});
