import { applyMapper, defineTool } from "@conduit/core";
import { z } from "zod";
import { ADAPTER_ID, MAPPERS } from "../mappers.js";
import { customer, type Customer } from "../shapes.js";
import type { MercadonaSession } from "../session.js";

export const getCustomerInput = z.object({});

export function toCustomer(payload: unknown): Customer {
  return customer.parse(applyMapper(MAPPERS, "customer", payload, ADAPTER_ID));
}

export const getCustomer = defineTool<MercadonaSession, typeof getCustomerInput>({
  name: "get_customer",
  description:
    "Get the signed-in Mercadona account holder: name, email and the postal code the catalog is served for.",
  descriptions: { es: "Obtiene el titular de la cuenta: nombre, correo y el código postal para el que se sirve el catálogo." },
  input: getCustomerInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session) {
    const { customerId } = await session.auth.token();
    const payload = await session.http.requestJson<unknown>(`/customers/${customerId}/`);
    return toCustomer(payload);
  },
});
