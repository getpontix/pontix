import { describe, expect, it, vi } from "vitest";
import type { MercadonaSession } from "../session.js";
import type { ShoppingList } from "../shapes.js";
import { createShoppingList, createShoppingListInput } from "./create-shopping-list.js";
import detailFixture from "../__fixtures__/shopping-list-detail.observed.json" with { type: "json" };

const NEW_ID = "3f0c6a52-0000-4000-8000-0000000000a1";

function fakeSession(created: unknown = { id: NEW_ID }) {
  const requestJson = vi.fn(async (_path: string, options?: { method?: string }) =>
    options?.method === "POST" ? created : detailFixture,
  );
  const session = {
    auth: { token: async () => ({ access: "t", customerId: "42" }) },
    http: { requestJson },
    warehouse: async () => "4045",
  } as unknown as MercadonaSession;
  return { session, requestJson };
}

describe("create_shopping_list", () => {
  it("is a write tool, so it stays off until the operator allows writes", () => {
    expect(createShoppingList.readOnly).toBe(false);
    expect(createShoppingList.description).toMatch(/^WRITES to your Mercadona shopping lists:/);
  });

  it("posts the name, then reads and returns the new list", async () => {
    const { session, requestJson } = fakeSession();

    const list = (await createShoppingList.execute(session, createShoppingListInput.parse({ name: " Mensual " }), {} as never)) as ShoppingList;

    expect(requestJson).toHaveBeenNthCalledWith(1, "/customers/42/shopping-lists/", {
      method: "POST",
      query: { lang: "es", wh: "4045" },
      body: { name: "Mensual" },
    });
    expect(requestJson).toHaveBeenNthCalledWith(2, `/customers/42/shopping-lists/${NEW_ID}/`, {
      query: { lang: "es", wh: "4045" },
    });
    expect(list).toMatchObject({ name: "Mensual", productCount: 1 });
  });

  it("does not mark the POST as safe to repeat, so a lost answer cannot make a second list", async () => {
    const { session, requestJson } = fakeSession();

    await createShoppingList.execute(session, { name: "Mensual" }, {} as never);

    expect(requestJson.mock.calls[0]?.[1]).not.toHaveProperty("safeToRepeat", true);
  });

  it("fails loudly, naming keys only, when the answer carries no list id", async () => {
    const { session, requestJson } = fakeSession({ uuid: "x" });

    await expect(createShoppingList.execute(session, { name: "Mensual" }, {} as never)).rejects.toThrowError(
      /Keys received: uuid/,
    );
    expect(requestJson).toHaveBeenCalledTimes(1);
  });

  it("still answers with the new id when reading the new list back fails, so a retry cannot duplicate it", async () => {
    const requestJson = vi.fn(async (_path: string, options?: { method?: string }) => {
      if (options?.method === "POST") return { id: NEW_ID };
      throw new Error("read-back failed");
    });
    const session = {
      auth: { token: async () => ({ access: "t", customerId: "42" }) },
      http: { requestJson },
      warehouse: async () => "4045",
    } as unknown as MercadonaSession;

    const list = await createShoppingList.execute(session, { name: "Mensual" }, {} as never);

    expect(list).toEqual({ id: NEW_ID, name: "Mensual", productCount: 0, items: [] });
    expect(requestJson).toHaveBeenCalledTimes(2);
  });

  it("rejects when the POST itself fails, without reading anything back", async () => {
    const requestJson = vi.fn(async () => {
      throw new Error("403");
    });
    const session = {
      auth: { token: async () => ({ access: "t", customerId: "42" }) },
      http: { requestJson },
      warehouse: async () => "4045",
    } as unknown as MercadonaSession;

    await expect(createShoppingList.execute(session, { name: "Mensual" }, {} as never)).rejects.toThrow("403");
    expect(requestJson).toHaveBeenCalledTimes(1);
  });

  it("rejects an empty or very long name", () => {
    expect(() => createShoppingListInput.parse({ name: "   " })).toThrow();
    expect(() => createShoppingListInput.parse({ name: "x".repeat(101) })).toThrow();
  });
});
