import { describe, expect, it } from "vitest";
import { PRODUCTS } from "../__fixtures__/payloads.js";
import { toProducts } from "../parse.js";
import type { FuelSession } from "../session.js";
import { listProductsInput, listProductsTool } from "./list-products.js";

describe("list_products", () => {
  it("returns every product with its id, name and code, and the credit", async () => {
    const session = { products: async () => toProducts(PRODUCTS) } as unknown as FuelSession;
    const out = (await listProductsTool.execute(session, listProductsInput.parse({}), {} as never)) as { total: number; products: unknown[]; attribution: string };
    expect(out.total).toBe(PRODUCTS.length);
    expect(out.products).toContainEqual({ id: "4", name: "Gasóleo A habitual", abbreviation: "GOA" });
    expect(out.attribution).toContain("Ministerio");
  });
});
