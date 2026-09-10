import { describe, expect, it } from "vitest";
import { toMatchPage } from "./shapes.js";
import matchesFixture from "./__fixtures__/matches.json" with { type: "json" };

/**
 * The fixtures are hypotheses, not recordings — see `__fixtures__/README.md`.
 * What these pin regardless is the mapper contract: the shape the model
 * receives, the tolerance for naming variants, and the promise that a mismatch
 * reports keys without leaking values.
 */
describe("toMatchPage", () => {
  it("maps a real match into our own shape", () => {
    // Against a fixture whose key names came from a live GET /v1/matches. Its
    // values are invented, the other players' included: they are third parties,
    // and only their number ever leaves this adapter.
    const page = toMatchPage(matchesFixture, 0, 20);

    expect(page.matches).toEqual([
      {
        id: "9e8d7c6b-5a49-3827-1605-f4e3d2c1b0a9",
        // Marked as UTC. Playtomic publishes a zone-less wall clock, so a match
        // booked for 19:00 CEST arrives as 17:00:00, and an unmarked value is
        // two hours of error a reader cannot detect.
        startsAt: "2026-09-12T17:00:00Z",
        sport: "PADEL",
        venue: "Padel Indoor Centre",
        court: "Padel 1",
        // Summed across `teams`, which is where this route puts players.
        playerCount: 3,
      },
    ]);
  });

  it("counts players across teams, not the teams themselves", () => {
    // `count` on `teams` would answer 2. The number anybody wants is 3.
    const page = toMatchPage(
      [
        {
          match_id: "m1",
          teams: [{ players: [{ user_id: "a" }, { user_id: "b" }] }, { players: [{ user_id: "c" }] }],
        },
      ],
      0,
      20,
    );

    expect(page.matches[0]?.playerCount).toBe(3);
  });

  it("says nothing about players when the route sends no teams", () => {
    expect(toMatchPage([{ match_id: "m1" }], 0, 20).matches[0]?.playerCount).toBeNull();
  });

  it("takes the court name from the flat field this route actually uses", () => {
    // Verified 2026-09-08: there is no `resource` object here, so the fallback
    // is what answers. The nested rule stays for a route that does nest it.
    expect(
      toMatchPage([{ match_id: "m1", resource_name: "Padel 3" }], 0, 20).matches[0]?.court,
    ).toBe("Padel 3");
    expect(
      toMatchPage([{ match_id: "m1", resource: { name: "Court 9" } }], 0, 20).matches[0]?.court,
    ).toBe("Court 9");
  });


  it("reads a paginated envelope as readily as a bare array", () => {
    const page = toMatchPage({ content: [{ match_id: "m1" }] }, 0, 20);

    expect(page.matches).toEqual([expect.objectContaining({ id: "m1" })]);
  });

  it("takes a flat venue name when there is no nested object", () => {
    const page = toMatchPage([{ match_id: "m1", tenant_name: "Club Padel" }], 0, 20);

    expect(page.matches[0]?.venue).toBe("Club Padel");
  });

  it("claims more pages only when the page came back full", () => {
    // No pagination envelope was captured, so a full page is the only signal.
    // Over-claiming would send the model chasing a page that does not exist.
    expect(toMatchPage([{ match_id: "a" }, { match_id: "b" }], 0, 2).hasMore).toBe(true);
    expect(toMatchPage([{ match_id: "a" }], 0, 2).hasMore).toBe(false);
  });

  it("fails loudly when the list is not where it should be", () => {
    expect(() => toMatchPage({ partidos: [] }, 0, 20)).toThrowError(/Keys received: partidos/);
  });

  it("names the keys it saw but never the values, which are personal data", () => {
    let message = "";
    try {
      toMatchPage({ jugador: "Ada Lovelace", direccion: "Calle Falsa 123" }, 0, 20);
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain("jugador");
    expect(message).not.toContain("Ada Lovelace");
    expect(message).not.toContain("Calle Falsa 123");
  });
});
