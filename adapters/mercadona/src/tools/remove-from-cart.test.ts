import { PontixError } from "@pontix/core/adapter";
import { describe, expect, it, vi } from "vitest";
import type { MercadonaSession } from "../session.js";
import type { Cart } from "../shapes.js";
import { removeFromCart, removeFromCartInput } from "./remove-from-cart.js";
import cartFixture from "../__fixtures__/cart.observed.json" with { type: "json" };

type Call = { path: string; options?: { method?: string; body?: unknown; query?: unknown; safeToRepeat?: boolean } };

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
  return { session, puts: () => calls.filter((call) => call.options?.method === "PUT") };
}

const stale = (status: number) =>
  new PontixError("upstream_unavailable", `Upstream responded ${status}`, { adapterId: "mercadona", upstreamStatus: status });

const run = (session: MercadonaSession, input: { productId: string }) =>
  removeFromCart.execute(session, removeFromCartInput.parse(input), {} as never);

describe("remove_from_cart", () => {
  it("is a write tool, so it stays off until the operator allows writes", () => {
    expect(removeFromCart.readOnly).toBe(false);
    expect(removeFromCart.description).toMatch(/^WRITES to your Mercadona cart:/);
    expect(removeFromCart.description).toMatch(/never places an order or pays/);
  });

  it("leaves the target line out and keeps the other lines with their versions and sources", async () => {
    const { session, puts } = fakeSession();

    await run(session, { productId: "10379" });

    expect(puts()).toHaveLength(1);
    expect(puts()[0]?.path).toBe("/customers/42/cart/");
    expect(puts()[0]?.options).toMatchObject({
      method: "PUT",
      safeToRepeat: true,
      query: { lang: "es", wh: "4045" },
      body: {
        id: "3f0c6a52-0000-4000-8000-000000000001",
        version: 7,
        lines: [{ quantity: 0.75, version: 1, product_id: "4241", sources: ["+SA"] }],
      },
    });
  });

  it("sends an empty line list when the last line goes", async () => {
    const single = { ...cartFixture, lines: [cartFixture.lines[0]] };
    const { session, puts } = fakeSession({ gets: [single] });

    await run(session, { productId: "10379" });

    expect((puts()[0]?.options?.body as { lines: unknown[] }).lines).toEqual([]);
  });

  it("sends no write and returns the cart when the product is not in it", async () => {
    const { session, puts } = fakeSession();

    const cart = (await run(session, { productId: "99" })) as Cart;

    expect(puts()).toHaveLength(0);
    expect(cart).toMatchObject({ version: 7, count: 2 });
    expect(cart.lines.map((line) => line.productId)).toEqual(["10379", "4241"]);
  });

  it("reads the cart again and retries once when the version was stale", async () => {
    const fresh = { ...cartFixture, version: 8 };
    const { session, puts } = fakeSession({ gets: [cartFixture, fresh], puts: [stale(409), cartFixture] });

    await run(session, { productId: "10379" });

    expect(puts()).toHaveLength(2);
    expect((puts()[1]?.options?.body as { version: number }).version).toBe(8);
  });

  it("gives up with a clear error after a second conflict, without a third attempt", async () => {
    const { session, puts } = fakeSession({ puts: [stale(409), stale(409), cartFixture] });

    await expect(run(session, { productId: "10379" })).rejects.toThrowError(/kept changing/);
    expect(puts()).toHaveLength(2);
  });

  it("rejects a product id that is not plain digits, at the schema and again at execute", async () => {
    for (const productId of ["", "abc", "12a", "1 2", "../1", "12345678901", "1,2"]) {
      expect(() => removeFromCartInput.parse({ productId })).toThrow();
    }
    const { session, puts } = fakeSession();
    await expect(removeFromCart.execute(session, { productId: "1;2" }, {} as never)).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(puts()).toHaveLength(0);
  });
});
