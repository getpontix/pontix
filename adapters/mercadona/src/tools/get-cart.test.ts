import { describe, expect, it, vi } from "vitest";
import type { MercadonaSession } from "../session.js";
import { toCart } from "../cart.js";
import type { Cart } from "../shapes.js";
import { getCart } from "./get-cart.js";
import cartFixture from "../__fixtures__/cart.observed.json" with { type: "json" };

describe("toCart", () => {
  it("maps lines, quantities and the total into our own shape", () => {
    expect(toCart(cartFixture)).toEqual({
      id: "3f0c6a52-0000-4000-8000-000000000001",
      version: 7,
      totalEur: 3.75,
      count: 2,
      lines: [
        {
          productId: "10379",
          name: "Leche entera Hacendado",
          packaging: "Brick 1 L",
          quantity: 2,
          unitPrice: 0.89,
          thumbnail: "https://prod-mercadona.imgix.net/images/10379.jpg",
        },
        {
          productId: "4241",
          name: "Plátano",
          packaging: "Al peso",
          quantity: 0.75,
          unitPrice: 1.99,
          thumbnail: "https://prod-mercadona.imgix.net/images/4241.jpg",
        },
      ],
    });
  });

  it("maps an empty cart", () => {
    expect(toCart({ id: "c", version: 1, lines: [], summary: { total: 0 }, products_count: 0 })).toEqual({
      id: "c",
      version: 1,
      totalEur: 0,
      count: 0,
      lines: [],
    });
  });

  it("fails loudly, naming keys only, when the lines are gone", () => {
    expect(() => toCart({ id: "c", items: [] })).toThrowError(/Keys received: id, items/);
  });
});

describe("get_cart", () => {
  it("is read-only and never cached", () => {
    expect(getCart.readOnly).toBe(true);
    expect(getCart.cacheTtlMs).toBeUndefined();
  });

  it("reads the cart of the signed-in customer", async () => {
    const requestJson = vi.fn(async () => cartFixture);
    const session = {
      auth: { token: async () => ({ access: "t", customerId: "42" }) },
      http: { requestJson },
    } as unknown as MercadonaSession;

    const cart = await getCart.execute(session, {}, {} as never);

    expect(requestJson).toHaveBeenCalledWith("/customers/42/cart/");
    expect((cart as Cart).lines).toHaveLength(2);
  });
});
