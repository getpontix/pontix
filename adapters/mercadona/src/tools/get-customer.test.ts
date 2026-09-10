import { describe, expect, it } from "vitest";
import { toCustomer } from "./get-customer.js";
import customerFixture from "../__fixtures__/customer.hypothesis.json" with { type: "json" };

/**
 * The fixtures are hypotheses, not recordings — see `__fixtures__/README.md`.
 * What these tests pin down regardless is the *mapper contract*: the shape the
 * model receives, the tolerance for naming variants, and the promise that a
 * mismatch reports keys without leaking values.
 */
describe("toCustomer", () => {
  it("maps the account holder into our own shape", () => {
    expect(toCustomer(customerFixture)).toEqual({
      id: "4815162342",
      email: "someone@example.test",
      firstName: "Someone",
      lastName: "Example",
      postalCode: "28001",
    });
  });

  it("accepts camelCase just as well as snake_case", () => {
    // Cheap insurance while the real field names are unconfirmed.
    expect(
      toCustomer({ id: "1", firstName: "Ada", lastName: "Lovelace", postalCode: "08001" }),
    ).toMatchObject({ firstName: "Ada", lastName: "Lovelace", postalCode: "08001" });
  });

  it("reports missing optional fields as null rather than inventing them", () => {
    expect(toCustomer({ id: "1" })).toEqual({
      id: "1",
      email: null,
      firstName: null,
      lastName: null,
      postalCode: null,
    });
  });

  it("fails loudly when the identifier is gone", () => {
    expect(() => toCustomer({ nombre: "Someone" })).toThrowError(/upstream|shape/i);
  });
});
