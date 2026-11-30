import { PontixError, applyMapper, upstreamChanged, z } from "@pontix/core/adapter";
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
  const current = parseRawCart(payload);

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

/**
 * The full body of `PUT /cart/` that drops one product's line.
 *
 * Removing a line means leaving it out of the list; the other lines go back
 * unchanged. Returns `undefined` when the product is not in the cart, so the
 * caller can skip the write altogether.
 */
export function buildCartRemoval(payload: unknown, productId: string): CartUpdate | undefined {
  const current = parseRawCart(payload);
  const kept = current.lines.filter((line) => String(line.product.id) !== productId);
  if (kept.length === current.lines.length) return undefined;

  return {
    id: current.id,
    ...(current.version === undefined ? {} : { version: current.version }),
    lines: kept.map((line) => ({
      quantity: line.quantity,
      ...(line.version === undefined ? {} : { version: line.version }),
      product_id: line.product.id,
      sources: line.sources ?? [SOURCE_SEARCH_ADD],
    })),
  };
}

function parseRawCart(payload: unknown): z.infer<typeof rawCart> {
  const parsed = rawCart.safeParse(payload);
  if (!parsed.success) throw upstreamChanged(ADAPTER_ID, "The cart response (lines to rewrite)", payload);
  return parsed.data;
}

/** Statuses a stale cart `version` could be answered with; the real one was not observed. */
const STALE_STATUSES = new Set([409, 412]);

function isStale(error: unknown): boolean {
  return error instanceof PontixError && error.upstreamStatus !== undefined && STALE_STATUSES.has(error.upstreamStatus);
}

async function writeOnce(
  session: MercadonaSession,
  rebuild: (raw: unknown) => CartUpdate | undefined,
): Promise<Cart> {
  const { customerId } = await session.auth.token();
  const wh = await session.warehouse();
  const raw = await fetchRawCart(session);
  const body = rebuild(raw);
  // Nothing to change: the cart is already as asked, so no write is sent.
  if (body === undefined) return toCart(raw);
  const payload = await session.http.requestJson<unknown>(`/customers/${customerId}/cart/`, {
    method: "PUT",
    query: { lang: "es", wh },
    body,
    // Every rebuild here yields a fixed end state (absolute quantity, line gone),
    // so sending it twice changes nothing more.
    safeToRepeat: true,
  });
  return toCart(payload);
}

/**
 * Read the cart, rebuild it with `rebuild`, PUT it, and return the updated cart.
 *
 * The cart changed between our read and our write (another tab, the app) when
 * the version is stale: read again and rebuild once more, then give up.
 */
export async function writeCart(
  session: MercadonaSession,
  rebuild: (raw: unknown) => CartUpdate | undefined,
): Promise<Cart> {
  try {
    return await writeOnce(session, rebuild);
  } catch (error) {
    if (!isStale(error)) throw error;
  }
  try {
    return await writeOnce(session, rebuild);
  } catch (error) {
    if (!isStale(error)) throw error;
    throw new PontixError(
      "upstream_unavailable",
      "The cart kept changing while it was being updated, so the product was not changed. Read the cart with mercadona_get_cart and try again.",
      { adapterId: ADAPTER_ID, cause: error },
    );
  }
}
