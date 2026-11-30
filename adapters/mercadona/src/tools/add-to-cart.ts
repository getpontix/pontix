import { PontixError, defineTool, z } from "@pontix/core/adapter";
import { fetchRawCart, toCart, buildCartUpdate } from "../cart.js";
import { ADAPTER_ID } from "../mappers.js";
import type { Cart } from "../shapes.js";
import type { MercadonaSession } from "../session.js";

/** Strict: the id becomes part of a request body that changes somebody's cart. */
const PRODUCT_ID = /^\d{1,10}$/;

export const addToCartInput = z.object({
  productId: z
    .string()
    .regex(PRODUCT_ID, "Digits only, as returned by mercadona_search_products")
    .describe("The product's `id`, from mercadona_search_products or mercadona_get_cart."),
  quantity: z
    .number()
    .gt(0)
    .max(999)
    // Bulk products (by weight) take decimals, to two places. Checked on the
    // value scaled to hundredths, because 0.07 % 0.01 is not 0 in floating point.
    .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, "At most two decimals")
    .describe(
      "The quantity the line should end up with, not an amount to add: units for packaged products, " +
        "kilos with up to two decimals for products sold by weight.",
    ),
});

/** Statuses a stale cart `version` could be answered with; the real one was not observed. */
const STALE_STATUSES = new Set([409, 412]);

function isStale(error: unknown): boolean {
  return error instanceof PontixError && error.upstreamStatus !== undefined && STALE_STATUSES.has(error.upstreamStatus);
}

async function writeOnce(session: MercadonaSession, productId: string, quantity: number): Promise<Cart> {
  const { customerId } = await session.auth.token();
  const wh = await session.warehouse();
  const body = buildCartUpdate(await fetchRawCart(session), productId, quantity);
  const payload = await session.http.requestJson<unknown>(`/customers/${customerId}/cart/`, {
    method: "PUT",
    query: { lang: "es", wh },
    body,
    // Sets the line to an absolute quantity, so sending it twice changes nothing more.
    safeToRepeat: true,
  });
  return toCart(payload);
}

export const addToCart = defineTool<MercadonaSession, typeof addToCartInput>({
  name: "add_to_cart",
  description:
    "WRITES to your Mercadona cart: sets one product's line to exactly the given quantity, creating the line if the " +
    "product is not in the cart yet. The quantity is the final amount, not an increment, so repeating the call changes " +
    "nothing more. Takes the product id (from mercadona_search_products) and the quantity. It never places an order " +
    "or pays: it only edits the cart. Returns the updated cart, in the same shape as mercadona_get_cart.",
  descriptions: {
    es:
      "ESCRIBE en tu carrito de Mercadona: deja la línea de un producto exactamente en la cantidad indicada y la crea si " +
      "el producto aún no está en el carrito. La cantidad es la final, no un incremento, así que repetir la llamada no " +
      "cambia nada más. Recibe el identificador del producto (el de mercadona_search_products) y la cantidad. Nunca " +
      "realiza un pedido ni paga: solo edita el carrito. Devuelve el carrito actualizado, con la misma forma que mercadona_get_cart.",
  },
  input: addToCartInput,
  readOnly: false,
  async execute(session, input) {
    // Validated again here: `execute` is also called directly, and the id ends up in a body.
    if (!PRODUCT_ID.test(input.productId)) {
      throw new PontixError("invalid_input", "productId must be a product id: digits only.", { adapterId: ADAPTER_ID });
    }
    const quantity = Math.round(input.quantity * 100) / 100;

    try {
      return await writeOnce(session, input.productId, quantity);
    } catch (error) {
      if (!isStale(error)) throw error;
    }
    // The cart changed between our read and our write (another tab, the app).
    // Read it again and set the line once more; the line set is absolute, so
    // nothing the other change did is undone beyond this one product.
    try {
      return await writeOnce(session, input.productId, quantity);
    } catch (error) {
      if (!isStale(error)) throw error;
      throw new PontixError(
        "upstream_unavailable",
        "The cart kept changing while it was being updated, so the product was not changed. Read the cart with mercadona_get_cart and try again.",
        { adapterId: ADAPTER_ID, cause: error },
      );
    }
  },
});
