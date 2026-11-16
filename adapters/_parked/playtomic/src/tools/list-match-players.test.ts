import { describe, expect, it } from "vitest";
import { toMatchRosters } from "./list-match-players.js";

/**
 * The fixtures are hypotheses, not recordings — see `__fixtures__/README.md`.
 * What these pin regardless is the mapper contract: the shape the model
 * receives, the tolerance for naming variants, and the promise that a mismatch
 * reports keys without leaking values.
 */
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
