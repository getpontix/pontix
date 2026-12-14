import { defineTool, z } from "@pontix/core/adapter";
import { ATTRIBUTION, ATTRIBUTION_ES, INPUT_ID, NEEDS_SESSION_EN, NEEDS_SESSION_ES } from "../ids.js";
import type { MasmovilSession } from "../session.js";

export const listInvoicesInput = z.object({
  accountId: z.string().trim().regex(INPUT_ID, "Digits only: the accountId from masmovil_list_lines").optional().describe("One account's accountId from masmovil_list_lines. Left out: every account"),
});

export const listInvoicesTool = defineTool<MasmovilSession, typeof listInvoicesInput>({
  name: "list_invoices",
  description:
    "List the invoices of one account, or of every account when no accountId is given: per invoice its invoiceNumber, invoice date, billing period, pay date, status, " +
    "currency, amountBeforeTax, taxRate, taxAmount, total and formattedTotal (the total as the site prints it). Use an invoiceNumber with masmovil_get_invoice_pdf. " +
    NEEDS_SESSION_EN +
    ATTRIBUTION,
  descriptions: {
    es:
      "Lista las facturas de una cuenta, o de todas si no se indica accountId: de cada una, su invoiceNumber, fecha de factura, periodo de facturación, fecha de pago, estado, " +
      "moneda, amountBeforeTax, taxRate, taxAmount, total y formattedTotal (el total tal como lo muestra la web). Usa un invoiceNumber con masmovil_get_invoice_pdf. " +
      NEEDS_SESSION_ES +
      ATTRIBUTION_ES,
  },
  input: listInvoicesInput,
  readOnly: true,
  cacheTtlMs: 600_000,
  async execute(session, input) {
    const accounts = await session.invoices(input.accountId);
    return {
      attribution: ATTRIBUTION,
      accounts: accounts.map(({ accountId, list }) => ({ accountId, total: list.invoices.length, skipped: list.skipped, invoices: list.invoices })),
    };
  },
});
