import { describe, expect, it, vi } from "vitest";
import type { MercadonaSession } from "../session.js";
import { toShoppingList } from "../shopping-lists.js";
import type { ShoppingList } from "../shapes.js";
import { getShoppingList, getShoppingListInput } from "./get-shopping-list.js";
import detailFixture from "../__fixtures__/shopping-list-detail.observed.json" with { type: "json" };
import flatFixture from "../__fixtures__/shopping-list-detail-products.observed.json" with { type: "json" };

const LIST_ID = "3f0c6a52-0000-4000-8000-0000000000a1";

describe("toShoppingList", () => {
  it("maps the list header and each product into our own shape", () => {
    expect(toShoppingList(detailFixture)).toEqual({
      id: LIST_ID,
      name: "Mensual",
      productCount: 1,
      items: [
        {
          productId: "5024",
          name: "Arroz redondo SOS",
          packaging: "Paquete",
          unitPrice: 1.88,
          referencePrice: 1.88,
          referenceFormat: "kg",
          recommendedQuantity: 1,
          available: true,
          url: "https://tienda.mercadona.es/product/5024/arroz-redondo-sos-paquete",
        },
      ],
    });
  });

  it("maps the flat shape the API sends without a web version, with no suggested quantity", () => {
    const [wrapped] = toShoppingList(detailFixture).items;

    expect(toShoppingList(flatFixture)).toEqual({
      id: LIST_ID,
      name: "Pontix prueba",
      productCount: 1,
      items: [{ ...wrapped, recommendedQuantity: null }],
    });
  });

  it("marks a flat product as unavailable when it is unpublished or has an unavailable date", () => {
    const flat = (product: Record<string, unknown>) => ({ id: "1", ...product });
    const result = toShoppingList({
      id: "l",
      products: [
        flat({ published: false, unavailable_from: null }),
        flat({ published: true, unavailable_from: "2026-12-05T00:00:00Z" }),
        flat({ published: true, unavailable_from: null }),
      ],
    });

    expect(result.items.map((entry) => entry.available)).toEqual([false, false, true]);
  });

  it("maps an empty list", () => {
    expect(toShoppingList({ id: "l", name: "Vacía", products_quantity: 0, items: [] })).toEqual({
      id: "l",
      name: "Vacía",
      productCount: 0,
      items: [],
    });
  });

  it("marks a product as unavailable when it is unpublished or has an unavailable date", () => {
    const item = (product: Record<string, unknown>) => ({ product: { id: "1", ...product }, recommended_quantity: 1 });
    const result = toShoppingList({
      id: "l",
      items: [
        item({ published: false, unavailable_from: null }),
        item({ published: true, unavailable_from: "2026-12-05T00:00:00Z" }),
      ],
    });

    expect(result.items.map((entry) => entry.available)).toEqual([false, false]);
  });

  it("fails loudly, naming keys only, when the products are gone", () => {
    expect(() => toShoppingList({ id: "l", stuff: [] })).toThrowError(/Keys received: id, stuff/);
  });
});

describe("get_shopping_list", () => {
  it("is read-only and never cached", () => {
    expect(getShoppingList.readOnly).toBe(true);
    expect(getShoppingList.cacheTtlMs).toBeUndefined();
  });

  it("reads the list by its id under the signed-in customer", async () => {
    const requestJson = vi.fn(async () => detailFixture);
    const session = {
      auth: { token: async () => ({ access: "t", customerId: "42" }) },
      http: { requestJson },
      warehouse: async () => "4045",
    } as unknown as MercadonaSession;

    const list = (await getShoppingList.execute(session, getShoppingListInput.parse({ listId: LIST_ID }), {} as never)) as ShoppingList;

    expect(requestJson).toHaveBeenCalledWith(`/customers/42/shopping-lists/${LIST_ID}/`, {
      query: { lang: "es", wh: "4045" },
    });
    expect(list.items).toHaveLength(1);
  });

  it("rejects an id that could change the request path, at the schema and again at execute", async () => {
    for (const listId of ["", "../cart", "a/b", "a?b=1", "a b", "x".repeat(65)]) {
      expect(() => getShoppingListInput.parse({ listId })).toThrow();
    }
    const requestJson = vi.fn();
    const session = { auth: { token: async () => ({ customerId: "42" }) }, http: { requestJson } } as unknown as MercadonaSession;
    await expect(getShoppingList.execute(session, { listId: "../cart" }, {} as never)).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(requestJson).not.toHaveBeenCalled();
  });
});
