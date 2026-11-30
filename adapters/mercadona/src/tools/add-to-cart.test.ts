import { PontixError } from "@pontix/core/adapter";
import { describe, expect, it, vi } from "vitest";
import type { MercadonaSession } from "../session.js";
import type { Cart } from "../shapes.js";
import { addToCart, addToCartInput } from "./add-to-cart.js";
import cartFixture from "../__fixtures__/cart.observed.json" with { type: "json" };

type Call = { path: string; options?: { method?: string; body?: unknown; query?: unknown; safeToRepeat?: boolean } };

/** A cart whose answers are scripted: each GET and each PUT consumes the next entry. */
function fakeSession(script: { gets?: unknown[]; puts?: Array<unknown | Error> } = {}) {
  const gets = [...(script.gets ?? [cartFixture, cartFixture, cartFixture])];
  const puts = [...(script.puts ?? [cartFixture])];
  const calls: Call[] = [];
  const requestJson = vi.fn(async (path: string, options?: Call["options"]) => {
    calls.push({ path, ...(options === undefined ? {} : { options }) });
    if (options?.method === "PUT") {
      const next = puts.shift();
      if (next instanceof Error) throw next;
      return next;
    }
    return gets.shift();
  });
  const session = {
    auth: { token: async () => ({ access: "t", customerId: "42" }) },
    http: { requestJson },
    warehouse: async () => "4045",
  } as unknown as MercadonaSession;
  return { session, calls, puts: () => calls.filter((call) => call.options?.method === "PUT") };
}

const stale = (status: number) =>
  new PontixError("upstream_unavailable", `Upstream responded ${status}`, { adapterId: "mercadona", upstreamStatus: status });

const run = (session: MercadonaSession, input: { productId: string; quantity: number }) =>
  addToCart.execute(session, addToCartInput.parse(input), {} as never);

describe("add_to_cart", () => {
  it("is a write tool, so it stays off until the operator allows writes", () => {
    expect(addToCart.readOnly).toBe(false);
    expect(addToCart.description).toMatch(/^WRITES to your Mercadona cart:/);
    expect(addToCart.description).toMatch(/never places an order or pays/);
  });

  it("sets an existing line to the absolute quantity and keeps every other line and version", async () => {
    const { session, puts } = fakeSession();

    await run(session, { productId: "10379", quantity: 5 });

    expect(puts()).toHaveLength(1);
    expect(puts()[0]?.path).toBe("/customers/42/cart/");
    expect(puts()[0]?.options).toMatchObject({
      method: "PUT",
      safeToRepeat: true,
      query: { lang: "es", wh: "4045" },
      body: {
        id: "3f0c6a52-0000-4000-8000-000000000001",
        version: 7,
        lines: [
          { quantity: 5, version: 3, product_id: "10379", sources: ["+SA"] },
          { quantity: 0.75, version: 1, product_id: "4241", sources: ["+SA"] },
        ],
      },
    });
  });

  it("appends a new product as a line with no version", async () => {
    const { session, puts } = fakeSession();

    await run(session, { productId: "99", quantity: 1 });

    const body = puts()[0]?.options?.body as { lines: Array<Record<string, unknown>> };
    expect(body.lines).toHaveLength(3);
    expect(body.lines[2]).toEqual({ quantity: 1, product_id: "99", sources: ["+SA"] });
    expect("version" in (body.lines[2] ?? {})).toBe(false);
  });

  it("returns the updated cart in the shape of get_cart", async () => {
    const { session } = fakeSession();

    const cart = (await run(session, { productId: "10379", quantity: 2 })) as Cart;

    expect(cart).toMatchObject({ version: 7, totalEur: 3.75, count: 2 });
    expect(cart.lines.map((line) => line.productId)).toEqual(["10379", "4241"]);
  });

  it("reads the cart again and retries once when the version was stale", async () => {
    const fresh = { ...cartFixture, version: 8 };
    const { session, puts } = fakeSession({ gets: [cartFixture, fresh], puts: [stale(409), cartFixture] });

    await run(session, { productId: "10379", quantity: 3 });

    expect(puts()).toHaveLength(2);
    expect((puts()[0]?.options?.body as { version: number }).version).toBe(7);
    expect((puts()[1]?.options?.body as { version: number }).version).toBe(8);
  });

  it("treats a 412 like a 409", async () => {
    const { session, puts } = fakeSession({ puts: [stale(412), cartFixture] });

    await run(session, { productId: "10379", quantity: 3 });

    expect(puts()).toHaveLength(2);
  });

  it("gives up with a clear error after a second conflict, without a third attempt", async () => {
    const { session, puts } = fakeSession({ puts: [stale(409), stale(409), cartFixture] });

    await expect(run(session, { productId: "10379", quantity: 3 })).rejects.toThrowError(/kept changing/);
    expect(puts()).toHaveLength(2);
  });

  it("does not retry an error that is not a stale version", async () => {
    const { session, puts } = fakeSession({ puts: [stale(500)] });

    await expect(run(session, { productId: "10379", quantity: 3 })).rejects.toMatchObject({ upstreamStatus: 500 });
    expect(puts()).toHaveLength(1);
  });

  it("reports drift, naming keys only, when the cart has no lines to rewrite", async () => {
    const { session, puts } = fakeSession({ gets: [{ id: "c", items: [] }] });

    await expect(run(session, { productId: "1", quantity: 1 })).rejects.toThrowError(/Keys received: id, items/);
    expect(puts()).toHaveLength(0);
  });

  it("rejects a product id that is not plain digits, at the schema and again at execute", async () => {
    for (const productId of ["", "abc", "12a", "1 2", "../1", "12345678901", "1,2"]) {
      expect(() => addToCartInput.parse({ productId, quantity: 1 })).toThrow();
    }
    const { session, puts } = fakeSession();
    await expect(addToCart.execute(session, { productId: "1;2", quantity: 1 }, {} as never)).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(puts()).toHaveLength(0);
  });

  it("accepts weights with up to two decimals and rejects the rest", () => {
    for (const quantity of [1, 0.35, 0.07, 1.15, 999]) {
      expect(addToCartInput.parse({ productId: "1", quantity }).quantity).toBe(quantity);
    }
    for (const quantity of [0, -1, 0.001, 1000, Number.NaN]) {
      expect(() => addToCartInput.parse({ productId: "1", quantity })).toThrow();
    }
  });
});
