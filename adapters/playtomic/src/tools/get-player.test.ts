import { describe, expect, it } from "vitest";
import { toPlayer } from "./get-player.js";
import playerFixture from "../__fixtures__/player.json" with { type: "json" };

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
