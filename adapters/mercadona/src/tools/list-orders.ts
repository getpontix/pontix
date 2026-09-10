import { applyMapper, defineTool } from "@conduit/core";
import { z } from "zod";
import { ADAPTER_ID, MAPPERS } from "../mappers.js";
import { orderPage, type OrderPage } from "../shapes.js";
import type { MercadonaSession } from "../session.js";

export const listOrdersInput = z.object({
  page: z
    .number()
    .int()
    .min(1)
    .default(1)
    .describe("Page of the order history, newest first. Starts at 1."),
});

export function toOrderPage(payload: unknown, page: number): OrderPage {
  // `page` comes from the request, not the response: it is what the caller
  // asked for, and no upstream field can rename it.
  return orderPage.parse(applyMapper(MAPPERS, "orderPage", payload, ADAPTER_ID, { page }));
}

export const listOrders = defineTool<MercadonaSession, typeof listOrdersInput>({
  name: "list_orders",
  description:
    "List the signed-in account's past Mercadona orders, newest first, one page at a time. Returns order id, date, status, total in euros and item count.",
  descriptions: { es: "Lista los pedidos anteriores de la cuenta, del más reciente al más antiguo, por páginas. Devuelve identificador, fecha, estado, total en euros y número de artículos." },
  input: listOrdersInput,
  readOnly: true,
  cacheTtlMs: 120_000,
  async execute(session, input) {
    const { customerId } = await session.auth.token();
    const payload = await session.http.requestJson<unknown>(`/customers/${customerId}/orders/`, {
      query: { page: input.page },
    });
    return toOrderPage(payload, input.page);
  },
});
