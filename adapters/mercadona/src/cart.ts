import { applyMapper } from "@pontix/core/adapter";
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
