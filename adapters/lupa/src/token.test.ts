import { describe, expect, it } from "vitest";
import { CARD, fakeToken } from "./__fixtures__/api.js";
import { cardCodeFromToken, cleanToken } from "./token.js";

describe("cardCodeFromToken", () => {
  it("reads the card code from the `sub` claim, without verifying anything", () => {
    expect(cardCodeFromToken(fakeToken())).toBe(CARD);
  });

  it("accepts what a person pastes around the token: a header name, quotes, a Bearer prefix, spaces", () => {
    const token = fakeToken();
    expect(cardCodeFromToken(`  token: ${token}\n`)).toBe(CARD);
    expect(cardCodeFromToken(`"${token}"`)).toBe(CARD);
    expect(cardCodeFromToken(`Bearer ${token}`)).toBe(CARD);
    expect(cleanToken(` ${token} `)).toBe(token);
  });

  it("reads a numeric `sub` too", () => {
    expect(cardCodeFromToken(fakeToken({ sub: 9999000000001 }))).toBe(CARD);
  });

  it.each([
    ["not a JWT", "not-a-token"],
    ["two parts", "aaa.bbb"],
    ["an empty part", "aaa..ccc"],
    ["characters a JWT never has", "aaa.b b.ccc"],
  ])("refuses a malformed token (%s) as invalid_input", (_name, value) => {
    expect(() => cardCodeFromToken(value)).toThrowError(expect.objectContaining({ code: "invalid_input" }));
  });

  it("refuses a payload that is not JSON, or not an object", () => {
    const text = (value: string) => `aaa.${Buffer.from(value).toString("base64url")}.ccc`;
    expect(() => cardCodeFromToken(text("{nope"))).toThrowError(expect.objectContaining({ code: "invalid_input" }));
    expect(() => cardCodeFromToken(text("[1]"))).toThrowError(expect.objectContaining({ code: "invalid_input" }));
  });

  it("refuses a token with no `sub`, or one that is not a card code, and never echoes the token", () => {
    const noSub = fakeToken({ iss: "Lupa" });
    expect(() => cardCodeFromToken(noSub)).toThrowError(/no `sub` claim/);
    expect(() => cardCodeFromToken(fakeToken({ sub: "someone@example.test" }))).toThrowError(/not a card code/);
    try {
      cardCodeFromToken(noSub);
    } catch (error) {
      expect((error as Error).message).not.toContain(noSub);
    }
  });
});
