import { describe, expect, it, vi } from "vitest";
import type { MercadonaSession } from "../session.js";
import { deleteShoppingList, deleteShoppingListInput } from "./delete-shopping-list.js";

const LIST_ID = "3f0c6a52-0000-4000-8000-0000000000a1";

function fakeSession() {
  // The write answers 200 with an empty body: a response whose `json()` would throw.
  const request = vi.fn(async () => new Response(null, { status: 200 }));
  const requestJson = vi.fn();
  const session = {
    auth: { token: async () => ({ access: "t", customerId: "42" }) },
    http: { request, requestJson },
    warehouse: async () => "4045",
  } as unknown as MercadonaSession;
  return { session, request, requestJson };
}

describe("delete_shopping_list", () => {
  it("is a write tool, so it stays off until the operator allows writes", () => {
    expect(deleteShoppingList.readOnly).toBe(false);
    expect(deleteShoppingList.description).toMatch(/^WRITES to your Mercadona shopping lists/);
    expect(deleteShoppingList.description).toMatch(/cannot be undone/);
  });

  it("deletes the list, reads no body and returns a small confirmation", async () => {
    const { session, request, requestJson } = fakeSession();

    const result = await deleteShoppingList.execute(session, deleteShoppingListInput.parse({ listId: LIST_ID }), {} as never);

    expect(request).toHaveBeenCalledWith(`/customers/42/shopping-lists/${LIST_ID}/`, {
      method: "DELETE",
      query: { lang: "es", wh: "4045" },
    });
    expect(requestJson).not.toHaveBeenCalled();
    expect(result).toEqual({ deleted: true, listId: LIST_ID });
  });

  it("rejects an id that could change the request path, sending nothing", async () => {
    expect(() => deleteShoppingListInput.parse({ listId: "../cart" })).toThrow();
    const { session, request } = fakeSession();
    await expect(deleteShoppingList.execute(session, { listId: "a/b" }, {} as never)).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(request).not.toHaveBeenCalled();
  });
});
