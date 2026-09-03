import { describe, expect, it } from "vitest";
import { toCustomer, toOrderPage } from "./schema.js";
import customerFixture from "./__fixtures__/customer.hypothesis.json" with { type: "json" };
import ordersFixture from "./__fixtures__/orders-page-1.hypothesis.json" with { type: "json" };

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

describe("toOrderPage", () => {
  it("maps a paginated envelope, normalising money and dates", () => {
    const page = toOrderPage(ordersFixture, 1);

    expect(page.page).toBe(1);
    expect(page.hasMore).toBe(true);
    expect(page.orders).toEqual([
      {
        id: "90001",
        placedAt: "2026-08-14T10:22:00+02:00",
        status: "delivered",
        // A decimal string upstream must not reach the model as a string.
        totalEur: 84.35,
        itemCount: 27,
      },
      {
        id: "90002",
        placedAt: "2026-08-01T18:05:00+02:00",
        status: "cancelled",
        totalEur: 12.9,
        itemCount: 3,
      },
    ]);
  });

  it("reports no further pages when the envelope offers no next link", () => {
    expect(toOrderPage({ count: 1, next: null, results: [{ id: 1 }] }, 2)).toMatchObject({
      page: 2,
      hasMore: false,
    });
  });

  it("handles a bare array, in case the endpoint is not paginated", () => {
    expect(toOrderPage([{ id: 7 }], 1)).toMatchObject({
      orders: [expect.objectContaining({ id: "7" })],
      hasMore: false,
    });
  });

  it("counts items from a line array when no explicit count is sent", () => {
    const page = toOrderPage({ results: [{ id: 1, lines: [{}, {}, {}] }] }, 1);

    expect(page.orders[0]?.itemCount).toBe(3);
  });

  it.each([
    ["1.234,56", 1234.56],
    ["1,234.56", 1234.56],
    ["12,90", 12.9],
    ["84.35", 84.35],
  ])("reads %s as a euro amount", (raw, expected) => {
    // A thousands separator used to survive normalisation, turn the string
    // into NaN and report a real total of 1234.56 to the model as null.
    const page = toOrderPage({ results: [{ id: 1, total: raw }] }, 1);

    expect(page.orders[0]?.totalEur).toBe(expected);
  });

  it("fails loudly when the list is not where it should be", () => {
    expect(() => toOrderPage({ pedidos: [] }, 1)).toThrowError(/Keys received: pedidos/);
  });

  it("names the keys it saw but never the values, which are personal data", () => {
    let message = "";
    try {
      toOrderPage({ nombre: "Ada Lovelace", direccion: "Calle Falsa 123" }, 1);
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain("nombre");
    expect(message).toContain("direccion");
    expect(message).not.toContain("Ada Lovelace");
    expect(message).not.toContain("Calle Falsa 123");
  });
});
