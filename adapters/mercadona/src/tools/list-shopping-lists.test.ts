import { describe, expect, it, vi } from "vitest";
import type { MercadonaSession } from "../session.js";
import { toShoppingListIndex } from "../shopping-lists.js";
import type { ShoppingListIndex } from "../shapes.js";
import { listShoppingLists } from "./list-shopping-lists.js";
import indexFixture from "../__fixtures__/shopping-lists.observed.json" with { type: "json" };

describe("toShoppingListIndex", () => {
  it("maps each list into id, name and product count", () => {
    expect(toShoppingListIndex(indexFixture)).toEqual({
      lists: [
        { id: "3f0c6a52-0000-4000-8000-0000000000a1", name: "Pontix prueba", productCount: 1 },
        { id: "3f0c6a52-0000-4000-8000-0000000000a2", name: "Fiesta", productCount: 0 },
      ],
    });
  });

  it("maps an empty index, the one shape that was observed", () => {
    expect(toShoppingListIndex({ shopping_lists: [] })).toEqual({ lists: [] });
  });

  it("fails loudly, naming keys only, when the envelope key is gone", () => {
    expect(() => toShoppingListIndex({ lists: [] })).toThrowError(/Keys received: lists/);
  });

  it("fails loudly, naming the keys sent, when an entry does not have the expected shape", () => {
    const entry = { uuid: "abc", title: "Mensual", secret: "never shown" };
    let message = "";
    try {
      toShoppingListIndex({ shopping_lists: [entry] });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toMatch(/Keys received: uuid, title, secret/);
    expect(message).not.toMatch(/never shown/);
  });
});

describe("list_shopping_lists", () => {
  it("is read-only and never cached", () => {
    expect(listShoppingLists.readOnly).toBe(true);
    expect(listShoppingLists.cacheTtlMs).toBeUndefined();
  });

  it("reads the lists of the signed-in customer, in the account's warehouse", async () => {
    const requestJson = vi.fn(async () => indexFixture);
    const session = {
      auth: { token: async () => ({ access: "t", customerId: "42" }) },
      http: { requestJson },
      warehouse: async () => "4045",
    } as unknown as MercadonaSession;

    const result = (await listShoppingLists.execute(session, {}, {} as never)) as ShoppingListIndex;

    expect(requestJson).toHaveBeenCalledWith("/customers/42/shopping-lists/", { query: { lang: "es", wh: "4045" } });
    expect(result.lists.map((list) => list.name)).toEqual(["Pontix prueba", "Fiesta"]);
  });
});
