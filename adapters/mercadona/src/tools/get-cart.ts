import { defineTool, z } from "@pontix/core/adapter";
import { fetchRawCart, toCart } from "../cart.js";
import type { MercadonaSession } from "../session.js";

export const getCartInput = z.object({});

export const getCart = defineTool<MercadonaSession, typeof getCartInput>({
  name: "get_cart",
  description:
    "Get the signed-in account's current Mercadona cart: each line with product id, name, packaging, quantity and unit " +
    "price in euros, plus the cart total and the number of products. Read-only; the cart is never cached.",
  descriptions: {
    es:
      "Obtiene el carrito actual de la cuenta en Mercadona: cada línea con identificador de producto, nombre, formato, " +
      "cantidad y precio unitario en euros, además del total del carrito y el número de productos. Solo lectura; el carrito nunca se guarda en caché.",
  },
  input: getCartInput,
  readOnly: true,
  async execute(session) {
    return toCart(await fetchRawCart(session));
  },
});
