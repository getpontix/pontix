import { defineTool, z } from "@pontix/core/adapter";
import { ATTRIBUTION, ATTRIBUTION_ES, NEEDS_SESSION_EN, NEEDS_SESSION_ES } from "../ids.js";
import type { MasmovilSession } from "../session.js";

export const listLinesInput = z.object({});

export const listLinesTool = defineTool<MasmovilSession, typeof listLinesInput>({
  name: "list_lines",
  description:
    "List the owner's MásMóvil accounts with their lines: per account its accountId, contract type, current billing period and next billing date; " +
    "per line its subscriptionId, phone number, type, connection type and status. Use the ids with masmovil_get_usage, masmovil_get_plan and masmovil_list_invoices. " +
    "Returns no name, address, email or ID number. " +
    NEEDS_SESSION_EN +
    ATTRIBUTION,
  descriptions: {
    es:
      "Lista las cuentas de MásMóvil del propietario con sus líneas: de cada cuenta, su accountId, tipo de contrato, periodo de facturación actual y próxima fecha de facturación; " +
      "de cada línea, su subscriptionId, número de teléfono, tipo, tipo de conexión y estado. Usa los ids con masmovil_get_usage, masmovil_get_plan y masmovil_list_invoices. " +
      "No devuelve nombre, dirección, email ni DNI. " +
      NEEDS_SESSION_ES +
      ATTRIBUTION_ES,
  },
  input: listLinesInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session) {
    const accounts = await session.lines();
    return { attribution: ATTRIBUTION, total: accounts.length, accounts };
  },
});
