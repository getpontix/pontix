import { describe, expect, it } from "vitest";
import { toProfile } from "./get-profile.js";
import usersMe from "../__fixtures__/users-me.capture.json" with { type: "json" };

/**
 * The fixture is the captured users/me body with the personal values replaced.
 * What these pin is the contract: what a model receives, and what it is not handed.
 */
describe("toProfile", () => {
  it("maps the account into our own shape", () => {
    expect(toProfile(usersMe)).toEqual({
      id: "u5k2m9q7w1zx",
      name: "Testuser",
      email: "someone@example.test",
      phone: "+34600000000",
      webSlug: "testuser-100200300",
      registeredAt: "2022-12-06T15:45:23.000Z",
    });
  });

  it("never hands over the avatar, gender or terms flag", () => {
    const keys = Object.keys(toProfile(usersMe));
    expect(keys).not.toContain("image");
    expect(keys).not.toContain("gender");
    expect(keys).not.toContain("has_accepted_terms");
  });

  it("falls back to the public handle when there is no first name", () => {
    const { first_name: _drop, ...rest } = usersMe;
    expect(toProfile(rest).name).toBe("Testuser");
  });

  it("reports absent optional fields as null rather than inventing them", () => {
    expect(toProfile({ id: "1" })).toEqual({
      id: "1",
      name: null,
      email: null,
      phone: null,
      webSlug: null,
      registeredAt: null,
    });
  });

  it("fails loudly when the identifier is gone", () => {
    expect(() => toProfile({ micro_name: "x" })).toThrowError(/upstream|shape/i);
  });
});
