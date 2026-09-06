import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyMapper, type MapperSet } from "@conduit/core";
import { z } from "zod";

export const ADAPTER_ID = "mercadona";

/**
 * Where each field is read from.
 *
 * Loaded from `mappers.json` rather than written here, because this is the part
 * that breaks: the drift reports showed an upstream renaming `results` to
 * `pedidos` while the authentication flow stayed untouched for months. A fact
 * about Mercadona's field names can be corrected without releasing a package;
 * a program cannot.
 *
 * Read from disk rather than imported, for two reasons. JSON module imports are
 * still experimental in Node and warn on every start; and an import is resolved
 * once, so the definitions could never be reloaded — which is the whole point of
 * making them data.
 *
 * The cast is not a validation, on purpose: this file ships inside the package
 * and is as trusted as the code beside it. A definition arriving from anywhere
 * else must be validated before it reaches here.
 */
const MAPPERS = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "mappers.json"), "utf8"),
) as MapperSet;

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
