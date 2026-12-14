import { defineTool, z } from "@pontix/core/adapter";
import { ATTRIBUTION, ATTRIBUTION_ES, INPUT_ID, INVOICE_NUMBER, NEEDS_SESSION_EN, NEEDS_SESSION_ES } from "../ids.js";
import type { MasmovilSession } from "../session.js";

export const getInvoicePdfInput = z.object({
  invoiceNumber: z.string().trim().regex(INVOICE_NUMBER, "Letters and digits only, as masmovil_list_invoices shows it").describe("The invoiceNumber from masmovil_list_invoices"),
  accountId: z.string().trim().regex(INPUT_ID, "Digits only: the accountId from masmovil_list_lines").optional().describe("The account that holds the invoice. Left out: the connector finds it"),
});

export const getInvoicePdfTool = defineTool<MasmovilSession, typeof getInvoicePdfInput>({
  name: "get_invoice_pdf",
  description:
    "Fetch one invoice as a PDF and store it on the server for a limited time. " +
    "Returns accountId, invoiceNumber, name, mimeType, size, expiresAt and url: a link the owner opens in the Pontix panel, signed in, to download the file. " +
    "You do not receive the file's contents; give the owner the link. " +
    NEEDS_SESSION_EN +
    ATTRIBUTION,
  descriptions: {
    es:
      "Trae una factura en PDF y la guarda en el servidor durante un tiempo limitado. " +
      "Devuelve accountId, invoiceNumber, name, mimeType, size, expiresAt y url: un enlace que el propietario abre en el panel de Pontix, con sesión iniciada, para descargar el archivo. " +
      "No recibes el contenido del archivo; entrega el enlace al propietario. " +
      NEEDS_SESSION_ES +
      ATTRIBUTION_ES,
  },
  input: getInvoicePdfInput,
  readOnly: true,
  async execute(session, input, context) {
    const pdf = await session.invoicePdf(input.invoiceNumber, input.accountId);
    const stored = await context.files.save({ name: `masmovil-${pdf.invoiceNumber}.pdf`, mimeType: "application/pdf", bytes: pdf.bytes, size: pdf.bytes.length });
    return {
      attribution: ATTRIBUTION,
      accountId: pdf.accountId,
      invoiceNumber: pdf.invoiceNumber,
      name: stored.name,
      mimeType: stored.mimeType,
      size: stored.size,
      expiresAt: stored.expiresAt.toISOString(),
      url: stored.url,
    };
  },
});
