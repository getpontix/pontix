import { describe, expect, it } from "vitest";
import { ONE_SUPPLY, TWO_SUPPLIES } from "./__fixtures__/session.js";
import { toContracts } from "./parse.js";
import { CONTRACTS } from "./__fixtures__/payloads.js";
import { currentContract, pickSupply } from "./supplies.js";

describe("pickSupply", () => {
  it("takes the only supply when no cups is given", () => {
    expect(pickSupply(ONE_SUPPLY, undefined).cups).toBe("ES0000000000000000AB0F");
  });

  it("asks for a cups when there are several, listing them", () => {
    const attempt = () => pickSupply(TWO_SUPPLIES, undefined);
    expect(attempt).toThrow(expect.objectContaining({ code: "invalid_input" }));
    expect(attempt).toThrowError(/ES0000000000000000AB0F.*ES0000000000000000CD0F/);
  });

  it("finds a cups ignoring case and spaces", () => {
    expect(pickSupply(TWO_SUPPLIES, " es0000000000000000cd0f ").distributorCode).toBe("8");
  });

  it("refuses a cups that is not on the account, listing the ones that are", () => {
    const attempt = () => pickSupply(ONE_SUPPLY, "ES9999");
    expect(attempt).toThrow(expect.objectContaining({ code: "invalid_input" }));
    expect(attempt).toThrowError(/ES0000000000000000AB0F/);
  });

  it("refuses an account with no supplies", () => {
    expect(() => pickSupply([], undefined)).toThrowError(/no supply points/);
  });
});

describe("currentContract", () => {
  const contracts = toContracts(CONTRACTS);

  it("picks the one in force on the day", () => {
    expect(currentContract(contracts, "2026-12-11")?.marketer).toBe("COMERCIALIZADORA ACTUAL SL");
    expect(currentContract(contracts, "2022-01-01")?.marketer).toBe("COMERCIALIZADORA ANTIGUA SA");
  });

  it("falls back to the newest when none covers the day", () => {
    expect(currentContract(contracts, "2018-01-01")?.marketer).toBe("COMERCIALIZADORA ACTUAL SL");
    expect(currentContract([], "2026-12-11")).toBeUndefined();
  });
});
