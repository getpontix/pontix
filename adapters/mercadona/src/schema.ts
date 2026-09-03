import { ConduitError } from "@conduit/core";
import { z } from "zod";

export const ADAPTER_ID = "mercadona";

/**
 * Normalised shapes returned to the model.
 *
 * These are ours, not Mercadona's. Upstream fields are mapped into this shape
 * so that an upstream rename breaks one mapper instead of every consumer, and
 * so the model receives a handful of relevant fields instead of the whole
 * storefront payload.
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

/**
 * Field resolution for an undocumented upstream.
 *
 * The captured collection recorded requests but never responses, so the exact
 * field names here are **unverified**. Guessing a single name would make the
 * adapter fail on a rename it could have survived, so each field lists the
 * candidates worth trying — the same tactic the working login script used —
 * and a miss produces an error that names the keys the upstream actually sent.
 * One real call is enough to collapse each list to the name that hit.
 */
function pick(payload: unknown, candidates: readonly string[]): unknown {
  if (typeof payload !== "object" || payload === null) return undefined;
  const record = payload as Record<string, unknown>;
  for (const key of candidates) {
    const value = record[key];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function text(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number") return String(value);
  return null;
}

/**
 * Storefront APIs report money as a number or as a decimal string, and a
 * Spanish one writes 1234.56 as "1.234,56".
 *
 * When both separators appear, the later one is the decimal point and the
 * other groups thousands. A single separator is genuinely ambiguous — "1.234"
 * is 1234 in Spain and 1.234 in English — so it is left to `Number` rather
 * than guessed at; the alternative is silently multiplying a total by 1000.
 */
function euros(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;

  const trimmed = value.trim();
  const lastComma = trimmed.lastIndexOf(",");
  const lastDot = trimmed.lastIndexOf(".");

  let normalised = trimmed;
  if (lastComma >= 0 && lastDot >= 0) {
    const grouping = lastComma > lastDot ? "." : ",";
    const decimal = lastComma > lastDot ? "," : ".";
    normalised = trimmed.split(grouping).join("").replace(decimal, ".");
  } else if (lastComma >= 0) {
    normalised = trimmed.replace(",", ".");
  }

  if (normalised === "") return null;
  const parsed = Number(normalised);
  return Number.isFinite(parsed) ? parsed : null;
}

function count(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (Array.isArray(value)) return value.length;
  return null;
}

/**
 * Reports a shape mismatch with the keys the upstream sent — and only the keys.
 *
 * An order payload carries names, addresses and payment details. None of that
 * belongs in an error message a model will read, so values never appear here.
 */
export function upstreamChanged(what: string, payload: unknown): ConduitError {
  const keys =
    typeof payload === "object" && payload !== null
      ? Object.keys(payload as Record<string, unknown>).join(", ")
      : typeof payload;
  return new ConduitError(
    "upstream_changed",
    `${what} did not match the expected shape. Keys received: ${keys || "(none)"}`,
    { adapterId: ADAPTER_ID },
  );
}

export function toCustomer(payload: unknown): Customer {
  const id = text(pick(payload, ["id", "customer_id", "customerId"]));
  if (id === null) throw upstreamChanged("The customer response", payload);

  return customer.parse({
    id,
    email: text(pick(payload, ["email", "email_address"])),
    firstName: text(pick(payload, ["first_name", "firstName", "name", "given_name"])),
    lastName: text(pick(payload, ["last_name", "lastName", "surname", "family_name"])),
    postalCode: text(pick(payload, ["postal_code", "postalCode", "zip_code", "zipCode", "cp"])),
  });
}

function toOrder(payload: unknown): Order {
  const id = text(pick(payload, ["id", "order_id", "orderId", "number", "code"]));
  if (id === null) throw upstreamChanged("An order in the response", payload);

  return {
    id,
    placedAt: text(
      pick(payload, ["order_date", "orderDate", "created_at", "createdAt", "date", "placed_at"]),
    ),
    status: text(pick(payload, ["status", "state", "status_name"])),
    totalEur: euros(pick(payload, ["total", "total_price", "totalPrice", "amount", "final_price"])),
    itemCount: count(pick(payload, ["item_count", "itemCount", "lines_count", "lines", "items"])),
  };
}

export function toOrderPage(payload: unknown, page: number): OrderPage {
  // The `?page=` query and trailing slashes point at Django REST Framework,
  // whose paginated envelope is `{ count, next, previous, results }`. Bare
  // arrays are handled too, in case this endpoint is not paginated at all.
  const rows = Array.isArray(payload) ? payload : pick(payload, ["results", "orders", "items", "data"]);
  if (!Array.isArray(rows)) throw upstreamChanged("The order history response", payload);

  const next = pick(payload, ["next", "next_page", "nextPage"]);

  return orderPage.parse({
    orders: rows.map(toOrder),
    page,
    hasMore: next !== undefined,
  });
}
