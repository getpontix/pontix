import { PontixError, defineTool, z } from "@pontix/core/adapter";
import { buildCartUpdate, writeCart } from "../cart.js";
import { ADAPTER_ID } from "../mappers.js";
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

    return writeCart(session, (raw) => buildCartUpdate(raw, input.productId, quantity));
  },
});
