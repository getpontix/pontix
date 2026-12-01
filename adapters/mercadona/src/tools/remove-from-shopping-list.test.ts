import { describe, expect, it, vi } from "vitest";
import type { MercadonaSession } from "../session.js";
import type { ShoppingList } from "../shapes.js";
import { removeFromShoppingList, removeFromShoppingListInput } from "./remove-from-shopping-list.js";
import detailFixture from "../__fixtures__/shopping-list-detail.observed.json" with { type: "json" };

const LIST_ID = "3f0c6a52-0000-4000-8000-0000000000a1";
const emptied = { ...detailFixture, products_quantity: 0, items: [] };
const emptiedFlat = { id: LIST_ID, name: "Pontix prueba", products_quantity: 0, products: [] };

function fakeSession(detail: unknown = emptied) {
  const order: string[] = [];
  // The write answers 200 with an empty body: a response whose `json()` would throw.
  const request = vi.fn(async (path: string, options?: { method?: string }) => {
    order.push(`${options?.method} ${path}`);
    return new Response(null, { status: 200 });
  });
  const requestJson = vi.fn(async (path: string) => {
    order.push(`GET ${path}`);
    return detail;
  });
  const session = {
    auth: { token: async () => ({ access: "t", customerId: "42" }) },
    http: { request, requestJson },
    warehouse: async () => "4045",
  } as unknown as MercadonaSession;
  return { session, request, requestJson, order };
}

describe("remove_from_shopping_list", () => {
  it("is a write tool, so it stays off until the operator allows writes", () => {
    expect(removeFromShoppingList.readOnly).toBe(false);
    expect(removeFromShoppingList.description).toMatch(/^WRITES to your Mercadona shopping lists:/);
  });

  it("deletes the product from the list, ignores the empty answer, then returns the list", async () => {
    const { session, request, order } = fakeSession();

    const list = (await removeFromShoppingList.execute(
      session,
      removeFromShoppingListInput.parse({ listId: LIST_ID, productId: "5024" }),
      {} as never,
    )) as ShoppingList;

    expect(request).toHaveBeenCalledWith(`/customers/42/shopping-lists/${LIST_ID}/products/5024/`, {
      method: "DELETE",
      query: { lang: "es", wh: "4045" },
    });
    expect(order).toEqual([
      `DELETE /customers/42/shopping-lists/${LIST_ID}/products/5024/`,
      `GET /customers/42/shopping-lists/${LIST_ID}/`,
    ]);
    expect(list).toMatchObject({ productCount: 0, items: [] });
  });

  it("returns the list read back in the flat shape the API sends without a web version", async () => {
    const { session } = fakeSession(emptiedFlat);

    const list = (await removeFromShoppingList.execute(session, { listId: LIST_ID, productId: "5024" }, {} as never)) as ShoppingList;

    expect(list).toMatchObject({ productCount: 0, items: [] });
  });

  it("rejects ids that could change the request path, sending nothing", async () => {
    for (const input of [
      { listId: LIST_ID, productId: "../1" },
      { listId: "a?b", productId: "1" },
    ]) {
      expect(() => removeFromShoppingListInput.parse(input)).toThrow();
    }
    const { session, request } = fakeSession();
    await expect(
      removeFromShoppingList.execute(session, { listId: LIST_ID, productId: "1/../2" }, {} as never),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(request).not.toHaveBeenCalled();
  });
});
