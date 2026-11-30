import { PontixError, defineTool, z } from "@pontix/core/adapter";
import { buildCartRemoval, writeCart } from "../cart.js";
import { ADAPTER_ID } from "../mappers.js";
import type { MercadonaSession } from "../session.js";

/** Strict: the id is matched against the cart's lines of a request that changes somebody's cart. */
const PRODUCT_ID = /^\d{1,10}$/;

export const removeFromCartInput = z.object({
  productId: z
    .string()
    .regex(PRODUCT_ID, "Digits only, as returned by mercadona_get_cart")
    .describe("The product's `id`, from mercadona_get_cart or mercadona_search_products."),
});

export const removeFromCart = defineTool<MercadonaSession, typeof removeFromCartInput>({
  name: "remove_from_cart",
  description:
    "WRITES to your Mercadona cart: removes one product's line entirely. If the product is not in the cart nothing " +
    "is changed, so repeating the call is harmless. Takes the product id (from mercadona_get_cart). It never places " +
    "an order or pays: it only edits the cart. Returns the updated cart, in the same shape as mercadona_get_cart.",
  descriptions: {
    es:
      "ESCRIBE en tu carrito de Mercadona: elimina por completo la línea de un producto. Si el producto no está en el " +
      "carrito no se cambia nada, así que repetir la llamada es inofensivo. Recibe el identificador del producto (el de " +
      "mercadona_get_cart). Nunca realiza un pedido ni paga: solo edita el carrito. Devuelve el carrito actualizado, con " +
      "la misma forma que mercadona_get_cart.",
  },
  input: removeFromCartInput,
  readOnly: false,
  async execute(session, input) {
    // Validated again here: `execute` is also called directly.
    if (!PRODUCT_ID.test(input.productId)) {
      throw new PontixError("invalid_input", "productId must be a product id: digits only.", { adapterId: ADAPTER_ID });
    }
    return writeCart(session, (raw) => buildCartRemoval(raw, input.productId));
  },
});
