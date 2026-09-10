import { applyMapper } from "@conduit/core";
import { z } from "zod";
import { MAPPERS } from "./mappers.js";

export const ADAPTER_ID = "mercadona";

/**
 * Normalised shapes returned to the model.
 *
 * These are ours, not Mercadona's, and they are deliberately **not** data.
 * A mapper may change where a value is read from; it may not change what a tool
 * promises, so this contract stays in code and validates every mapped result.
 */
export const customer = z.object({
  id: z.string(),
  email: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  postalCode: z.string().nullable(),
});

export const order = z.object({
  id: z.string(),
  /** Exactly as reported upstream — no timezone guessing on our side. */
  placedAt: z.string().nullable(),
  status: z.string().nullable(),
  totalEur: z.number().nullable(),
  itemCount: z.number().nullable(),
});

export const orderPage = z.object({
  orders: z.array(order),
  page: z.number().int(),
  hasMore: z.boolean(),
});

export type Customer = z.infer<typeof customer>;
export type Order = z.infer<typeof order>;
export type OrderPage = z.infer<typeof orderPage>;

export const getCustomerInput = z.object({});

export const listOrdersInput = z.object({
  page: z
    .number()
    .int()
    .min(1)
    .default(1)
    .describe("Page of the order history, newest first. Starts at 1."),
});

export function toCustomer(payload: unknown): Customer {
  return customer.parse(applyMapper(MAPPERS, "customer", payload, ADAPTER_ID));
}

export function toOrderPage(payload: unknown, page: number): OrderPage {
  // `page` comes from the request, not the response: it is what the caller
  // asked for, and no upstream field can rename it.
  return orderPage.parse(applyMapper(MAPPERS, "orderPage", payload, ADAPTER_ID, { page }));
}
