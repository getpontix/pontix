import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GTFS_FIXTURE } from "../__fixtures__/gtfs.js";
import { TRAINS_REPLY } from "../__fixtures__/fares.js";
import { parseDwrReply } from "../dwr.js";
import { mapFareSearch } from "../fares.js";
import { parseGtfs } from "../gtfs.js";
import type { RenfeSession } from "../session.js";
import { searchFares, searchFaresInput, searchFaresTool } from "./search-fares.js";

const gtfs = parseGtfs(GTFS_FIXTURE);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-10T12:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

function session(journeys = mapFareSearch(parseDwrReply(TRAINS_REPLY))) {
  const fares = vi.fn(async () => journeys);
  return { fares, session: { timetable: async () => gtfs, fares } as unknown as RenfeSession };
}

const run = (s: RenfeSession, input: object) => searchFares(s, searchFaresInput.parse(input));

describe("renfe_search_fares", () => {
  it("searches one station against another by id or by name", async () => {
    const { session: s, fares } = session();
    const out = await run(s, { origin: "Zaragoza", destination: "71801", date: "2026-12-17" });

    expect(fares).toHaveBeenCalledWith({
      origin: { code: "65000", name: "ZARAGOZA-DELICIAS", city: false },
      destination: { code: "71801", name: "BARCELONA-SANTS", city: false },
      date: "2026-12-17",
    });
    expect(out.attribution).toContain("Renfe sales site");
    expect(out.attribution).not.toContain("CC BY");
    expect(out.currency).toBe("EUR");
    expect(out.total).toBe(2);
    expect(out.journeys[0]).toMatchObject({ departs: "07:05", cheapestEur: 40.05, direct: true });
    expect(out.journeys[0]?.fares[0]).toMatchObject({ name: "Básico", priceEur: 40.05 });
    expect(out).not.toHaveProperty("note");
  });

  it("searches Madrid as a whole city, the one city code it knows", async () => {
    const { session: s, fares } = session();
    await run(s, { origin: "Madrid", destination: "barcelona sants", date: "2026-12-17" });
    expect(fares).toHaveBeenCalledWith(expect.objectContaining({ origin: { code: "MADRI", name: "MADRID", city: true } }));
  });

  it("asks for one station when a name covers several, listing them", async () => {
    const { session: s, fares } = session();
    await expect(run(s, { origin: "Alcalá", destination: "Cádiz", date: "2026-12-17" })).resolves.toBeDefined();
    await expect(run(s, { origin: "ma", destination: "Cádiz", date: "2026-12-17" })).rejects.toMatchObject({
      code: "invalid_input",
      message: expect.stringMatching(/matches 2 stations: .*Atocha \(60000\).*one station at a time/),
    });
    expect(fares).toHaveBeenCalledTimes(1);
  });

  it("points to renfe_search_stations for an unknown station", async () => {
    const { session: s, fares } = session();
    await expect(run(s, { origin: "Narnia", destination: "Cádiz", date: "2026-12-17" })).rejects.toMatchObject({
      code: "invalid_input",
      message: expect.stringMatching(/renfe_search_stations/),
    });
    expect(fares).not.toHaveBeenCalled();
  });

  it("refuses a bad date, a past date and the same place twice, before asking Renfe", async () => {
    const { session: s, fares } = session();
    await expect(run(s, { origin: "Cádiz", destination: "Zaragoza", date: "17/12/2026" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(run(s, { origin: "Cádiz", destination: "Zaragoza", date: "2026-02-30" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(run(s, { origin: "Cádiz", destination: "Zaragoza", date: "2026-12-09" })).rejects.toMatchObject({
      code: "invalid_input",
      message: expect.stringMatching(/has passed/),
    });
    await expect(run(s, { origin: "Cádiz", destination: "11111", date: "2026-12-17" })).rejects.toMatchObject({ message: expect.stringMatching(/same place/) });
    expect(fares).not.toHaveBeenCalled();
    // Today is fine.
    await expect(run(s, { origin: "Cádiz", destination: "Zaragoza", date: "2026-12-10" })).resolves.toBeDefined();
  });

  it("validates the input shape and defaults the limit", () => {
    expect(searchFaresInput.parse({ origin: "a", destination: "b", date: "2026-12-17" }).limit).toBe(20);
    expect(() => searchFaresInput.parse({ origin: "", destination: "b", date: "2026-12-17" })).toThrow();
    expect(() => searchFaresInput.parse({ origin: "a", destination: "b", date: "2026-12-17", limit: 51 })).toThrow();
  });

  it("limits the journeys and keeps the total", async () => {
    const { session: s } = session();
    const out = await run(s, { origin: "Cádiz", destination: "Zaragoza", date: "2026-12-17", limit: 1 });
    expect(out.journeys).toHaveLength(1);
    expect(out.total).toBe(2);
  });

  it("explains an empty day, and a day where every train is sold out", async () => {
    const empty = session({ from: null, to: null, journeys: [] });
    const none = await run(empty.session, { origin: "Cádiz", destination: "Zaragoza", date: "2026-12-17" });
    expect(none.total).toBe(0);
    expect(none.note).toMatch(/lists no train/);
    expect(none.origin).toBe("CÁDIZ");

    const soldOut = session({
      from: "A",
      to: "B",
      journeys: [{ departs: "10:00", arrives: "12:00", durationMinutes: 120, direct: true, trainTypes: ["AVE"], transferMinutes: null, available: false, cheapestEur: null, fares: [] }],
    });
    expect((await run(soldOut.session, { origin: "Cádiz", destination: "Zaragoza", date: "2026-12-17" })).note).toMatch(/sold out/);
  });

  it("is a read-only tool that caches for a few minutes, described in English and Spanish", () => {
    expect(searchFaresTool.name).toBe("search_fares");
    expect(searchFaresTool.readOnly).toBe(true);
    expect(searchFaresTool.cacheTtlMs).toBe(300_000);
    expect(searchFaresTool.description).toContain("Renfe sales site");
    expect(searchFaresTool.descriptions?.["es"]).toContain("web de venta de Renfe");
  });

  it("passes a failure from the sales site on unchanged", async () => {
    const fares = vi.fn(async () => {
      throw Object.assign(new Error("queue"), { code: "upstream_unavailable" });
    });
    const s = { timetable: async () => gtfs, fares } as unknown as RenfeSession;
    await expect(run(s, { origin: "Cádiz", destination: "Zaragoza", date: "2026-12-17" })).rejects.toMatchObject({ code: "upstream_unavailable" });
  });
});
