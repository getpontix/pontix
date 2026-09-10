import { describe, expect, it } from "vitest";
import { toOrderPage } from "./list-orders.js";
import ordersFixture from "../__fixtures__/orders-page-1.hypothesis.json" with { type: "json" };

/**
 * The fixtures are hypotheses, not recordings — see `__fixtures__/README.md`.
 * What these tests pin down regardless is the *mapper contract*: the shape the
 * model receives, the tolerance for naming variants, and the promise that a
 * mismatch reports keys without leaking values.
 */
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
