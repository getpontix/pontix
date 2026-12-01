import { describe, expect, it, vi } from "vitest";
import type { MercadonaSession } from "../session.js";
import type { ShoppingList } from "../shapes.js";
import { addToShoppingList, addToShoppingListInput } from "./add-to-shopping-list.js";
import flatFixture from "../__fixtures__/shopping-list-detail-products.observed.json" with { type: "json" };
import detailFixture from "../__fixtures__/shopping-list-detail.observed.json" with { type: "json" };

const LIST_ID = "3f0c6a52-0000-4000-8000-0000000000a1";

function fakeSession(detail: unknown = detailFixture) {
  const order: string[] = [];
  // The write answers 201 with an empty body: a response whose `json()` would throw.
  const request = vi.fn(async (path: string, options?: { method?: string }) => {
    order.push(`${options?.method} ${path}`);
    return new Response(null, { status: 201 });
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

describe("add_to_shopping_list", () => {
  it("is a write tool, so it stays off until the operator allows writes", () => {
    expect(addToShoppingList.readOnly).toBe(false);
    expect(addToShoppingList.description).toMatch(/^WRITES to your Mercadona shopping lists:/);
    expect(addToShoppingList.description).toMatch(/never places an order or pays/);
  });

  it("posts the product as merca_code, ignores the empty answer, then returns the list", async () => {
    const { session, request, order } = fakeSession();

    const list = (await addToShoppingList.execute(
      session,
      addToShoppingListInput.parse({ listId: LIST_ID, productId: "5024" }),
      {} as never,
    )) as ShoppingList;

    expect(request).toHaveBeenCalledWith(`/customers/42/shopping-lists/${LIST_ID}/products/`, {
      method: "POST",
      query: { lang: "es", wh: "4045" },
      body: { merca_code: "5024" },
    });
    expect(order).toEqual([
      `POST /customers/42/shopping-lists/${LIST_ID}/products/`,
      `GET /customers/42/shopping-lists/${LIST_ID}/`,
    ]);
    expect(list.items.map((item) => item.productId)).toEqual(["5024"]);
  });

  it("returns the list read back in the flat shape the API sends without a web version", async () => {
    const { session } = fakeSession(flatFixture);

    const list = (await addToShoppingList.execute(session, { listId: LIST_ID, productId: "5024" }, {} as never)) as ShoppingList;

    expect(list.items).toMatchObject([{ productId: "5024", name: "Arroz redondo SOS", recommendedQuantity: null }]);
  });

  it("rejects ids that could change the request, at the schema and again at execute, sending nothing", async () => {
    for (const input of [
      { listId: "../cart", productId: "5024" },
      { listId: LIST_ID, productId: "50 24" },
      { listId: LIST_ID, productId: "" },
      { listId: "", productId: "5024" },
    ]) {
      expect(() => addToShoppingListInput.parse(input)).toThrow();
    }
    const { session, request, requestJson } = fakeSession();
    await expect(addToShoppingList.execute(session, { listId: LIST_ID, productId: "1;2" }, {} as never)).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(addToShoppingList.execute(session, { listId: "a/b", productId: "1" }, {} as never)).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(request).not.toHaveBeenCalled();
    expect(requestJson).not.toHaveBeenCalled();
  });
});
