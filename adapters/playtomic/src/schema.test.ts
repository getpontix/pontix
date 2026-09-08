import { describe, expect, it } from "vitest";
import { toMatchPage, toMatchRosters, toPlayer } from "./schema.js";
import playerFixture from "./__fixtures__/player.json" with { type: "json" };
import matchesFixture from "./__fixtures__/matches.json" with { type: "json" };

/**
 * The fixtures are hypotheses, not recordings — see `__fixtures__/README.md`.
 * What these pin regardless is the mapper contract: the shape the model
 * receives, the tolerance for naming variants, and the promise that a mismatch
 * reports keys without leaking values.
 */

describe("toPlayer", () => {
  it("maps the account holder into our own shape", () => {
    // Against a fixture whose key names came from a real /v2/users/me, not
    // from a guess. Its values are invented: the capture that produced the
    // names records key names only, so nobody's account reaches a fixture.
    expect(toPlayer(playerFixture)).toEqual({
      id: "5f0a1b2c-3d4e-5f60-7a8b-9c0d1e2f3a4b",
      displayName: "Someone Example",
      email: "someone@example.test",
      gender: "MALE",
    });
  });

  it("ignores the two dozen fields we did not ask for", () => {
    // The real response carries 33 keys — pictures, permissions, linked
    // accounts, a premium flag. A model gets five of them, which is the point
    // of mapping into a shape we own.
    const mapped = toPlayer(playerFixture);

    expect(Object.keys(mapped).sort()).toEqual(["displayName", "email", "gender", "id"]);
  });

  it("reports missing optional fields as null rather than inventing them", () => {
    expect(toPlayer({ user_id: "1" })).toEqual({
      id: "1",
      displayName: null,
      email: null,
      gender: null,
    });
  });

  it("fails loudly when the identifier is gone", () => {
    // `user_id` is now the only spelling accepted: one real call told us that,
    // so the tolerance for four guesses is dead weight. If Playtomic renames
    // it, the drift report names the new key and the fix is one line of JSON.
    expect(() => toPlayer({ nombre: "Someone" })).toThrowError(/Keys received: nombre/);
    expect(() => toPlayer({ id: "1" })).toThrowError(/Keys received: id/);
  });
});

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

describe("toMatchRosters", () => {
  const payload = [
    {
      match_id: "m1",
      teams: [
        {
          players: [
            { name: "Player A", level_value: 3.1, email: "player-a@example.test", phone: "+34600000000" },
            { name: "Player B", level_value: "2.8" },
          ],
        },
        { players: [{ name: "Player C" }, { name: "Angel", user_id: "me", level_value: 2.5 }] },
      ],
    },
    { match_id: "m2", teams: [{ players: [{ name: "Someone" }] }] },
  ];

  it("flattens the players out of the teams", () => {
    const [first] = toMatchRosters(payload, "me");

    expect(first?.matchId).toBe("m1");
    expect(first?.players.map((one) => one.name)).toEqual(["Player A", "Player B", "Player C"]);
  });

  it("returns a name and a level, and nothing else about a person", () => {
    // The route also publishes each player's email, phone number, DUPR id and
    // photographs. Knowing who you are playing with needs none of that, and
    // every extra field is a third party's detail handed somewhere it did not
    // need to go.
    const [first] = toMatchRosters(payload, "me");
    const [ana] = first?.players ?? [];

    expect(Object.keys(ana ?? {}).sort()).toEqual(["level", "name", "position"]);
    expect(JSON.stringify(first)).not.toContain("player-a@example.test");
    expect(JSON.stringify(first)).not.toContain("+34600000000");
  });

  it("reads a level published as a string", () => {
    expect(toMatchRosters(payload, "me")[0]?.players[1]?.level).toBe(2.8);
  });

  it("says nothing rather than guessing when a level is absent", () => {
    expect(toMatchRosters(payload, "me")[0]?.players[2]?.level).toBeNull();
  });

  it("leaves the account holder out, matched on the id the login returned", () => {
    // Everything behind the third-party gate should be somebody else's data and
    // nothing more. Leaving the operator in would put their own name behind an
    // opt-in that exists to protect other people, and would make the tool's own
    // description false.
    const [first] = toMatchRosters(payload, "me");

    expect(first?.players.map((one) => one.name)).toEqual(["Player A", "Player B", "Player C"]);
    expect(JSON.stringify(first)).not.toContain("Angel");
  });

  it("matches on the id, not the name, so a namesake is not dropped", () => {
    // Two people can share a name. Dropping somebody from a roster by
    // coincidence would be worse than showing one row too many.
    const rosters = toMatchRosters(
      [{ match_id: "m1", teams: [{ players: [{ name: "Angel", user_id: "someone-else" }] }] }],
      "me",
    );

    expect(rosters[0]?.players.map((one) => one.name)).toEqual(["Angel"]);
  });

  it("narrows to one match when asked", () => {
    expect(toMatchRosters(payload, "me", "m2").map((one) => one.matchId)).toEqual(["m2"]);
    expect(toMatchRosters(payload, "me", "nope")).toEqual([]);
  });

  it("skips a row with no match id rather than inventing one", () => {
    expect(toMatchRosters([{ teams: [{ players: [{ name: "Player A" }] }] }], "me")).toEqual([]);
  });

  it("reports an empty roster for a match with no teams", () => {
    expect(toMatchRosters([{ match_id: "m1" }], "me")).toEqual([{ matchId: "m1", players: [] }]);
  });

  it("fails loudly when a player has no name", () => {
    // A roster of anonymous entries answers the question with nothing. Better
    // to say the shape changed.
    expect(() => toMatchRosters([{ match_id: "m1", teams: [{ players: [{ nombre: "Player A" }] }] }], "me")).toThrowError(
      /Keys received: nombre/,
    );
  });
});
