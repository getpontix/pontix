import { applyMapper, upstreamChanged, z } from "@pontix/core/adapter";
import { ADAPTER_ID, MAPPERS } from "./mappers.js";
import { cart, type Cart } from "./shapes.js";
import type { MercadonaSession } from "./session.js";

/** The cart as the model sees it, mapped from the upstream payload. */
export function toCart(payload: unknown): Cart {
  const mapped = applyMapper(MAPPERS, "cart", payload, ADAPTER_ID);
  return cart.parse({
    id: mapped["id"],
    version: mapped["version"],
    totalEur: mapped["total"],
    count: mapped["count"],
    lines: mapped["lines"],
  });
}

/** Reads the signed-in customer's cart, unparsed: the write path needs the raw lines. */
export async function fetchRawCart(session: MercadonaSession): Promise<unknown> {
  const { customerId } = await session.auth.token();
  return session.http.requestJson<unknown>(`/customers/${customerId}/cart/`);
}

/**
 * What the write path needs from the cart, read from the raw payload.
 *
 * Not a mapper, on purpose: the write is a wire contract, not a view. The cart
 * is replaced as a whole, so every existing line must go back exactly as it
 * came — its `version` and `sources` included — and those are carried through
 * untouched rather than normalised into our own shape.
 */
const rawCart = z.object({
  id: z.union([z.string(), z.number()]),
  version: z.number().optional(),
  lines: z.array(
    z.object({
      quantity: z.number(),
      version: z.number().optional(),
      sources: z.array(z.string()).optional(),
      product: z.object({ id: z.union([z.string(), z.number()]) }),
    }),
  ),
});

/** The source the web client tags a line added from search with. */
const SOURCE_SEARCH_ADD = "+SA";

export interface CartUpdate {
  readonly id: string | number;
  readonly version?: number;
  readonly lines: ReadonlyArray<{
    readonly quantity: number;
    readonly version?: number;
    readonly product_id: string | number;
    readonly sources: readonly string[];
  }>;
}

/**
 * The full body of `PUT /cart/` that sets one product's line to `quantity`.
 *
 * Other lines are sent back unchanged. The target line keeps its `version` and
 * `sources`; a product not in the cart is appended with no `version`.
 */
export function buildCartUpdate(payload: unknown, productId: string, quantity: number): CartUpdate {
  const parsed = rawCart.safeParse(payload);
  if (!parsed.success) throw upstreamChanged(ADAPTER_ID, "The cart response (lines to rewrite)", payload);
  const current = parsed.data;

  let found = false;
  const lines = current.lines.map((line) => {
    const isTarget = String(line.product.id) === productId;
    if (isTarget) found = true;
    return {
      quantity: isTarget ? quantity : line.quantity,
      ...(line.version === undefined ? {} : { version: line.version }),
      product_id: line.product.id,
      sources: line.sources ?? [SOURCE_SEARCH_ADD],
    };
  });
  if (!found) lines.push({ quantity, product_id: productId, sources: [SOURCE_SEARCH_ADD] });

  return { id: current.id, ...(current.version === undefined ? {} : { version: current.version }), lines };
}
