import { describe, expect, it } from "vitest";
import { toMatchPage, toPlayer } from "./schema.js";
import playerFixture from "./__fixtures__/player.hypothesis.json" with { type: "json" };
import matchesFixture from "./__fixtures__/matches.hypothesis.json" with { type: "json" };

/**
 * The fixtures are hypotheses, not recordings — see `__fixtures__/README.md`.
 * What these pin regardless is the mapper contract: the shape the model
 * receives, the tolerance for naming variants, and the promise that a mismatch
 * reports keys without leaking values.
 */

describe("toPlayer", () => {
  it("maps the account holder into our own shape", () => {
    expect(toPlayer(playerFixture)).toEqual({
      id: "5f0a1b2c-3d4e-5f60-7a8b-9c0d1e2f3a4b",
      displayName: "Someone Example",
      email: "someone@example.test",
      level: 3.42,
      gender: "MALE",
    });
  });

  it("reads a level published as a string as a number", () => {
    expect(toPlayer({ id: "1", level_value: "4.15" }).level).toBe(4.15);
  });

  it("reports missing optional fields as null rather than inventing them", () => {
    expect(toPlayer({ id: "1" })).toEqual({
      id: "1",
      displayName: null,
      email: null,
      level: null,
      gender: null,
    });
  });

  it("fails loudly when the identifier is gone", () => {
    expect(() => toPlayer({ nombre: "Someone" })).toThrowError(/Keys received: nombre/);
  });
});

describe("toMatchPage", () => {
  it("maps a match, flattening the venue and the court out of their objects", () => {
    const page = toMatchPage(matchesFixture, 0, 20);

    expect(page.matches).toEqual([
      {
        id: "9e8d7c6b-5a49-3827-1605-f4e3d2c1b0a9",
        startsAt: "2026-09-12T19:00:00",
        sport: "PADEL",
        venue: "Padel Indoor Centre",
        court: "Court 3",
        // Counted from the player array, since no explicit count was captured.
        playerCount: 3,
      },
    ]);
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
