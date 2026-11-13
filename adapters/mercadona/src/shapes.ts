import { z } from "@conduit/core/adapter";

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
