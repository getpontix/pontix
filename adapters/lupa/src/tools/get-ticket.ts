import { defineTool, z } from "@pontix/core/adapter";
import { extractPdfLines } from "../pdf.js";
import type { LupaSession } from "../session.js";
import { parseTicket } from "../ticket.js";

export const getTicketInput = z.object({
  ticketId: z
    .union([z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, "Letters, digits, - and _ only"), z.number().int().nonnegative()])
    .describe("Ticket id returned by lupa_list_tickets (its `ticketId`)"),
});

export const getTicketTool = defineTool<LupaSession, typeof getTicketInput>({
  name: "get_ticket",
  description:
    "Read one of your own Club Lupa tickets in full, from its PDF (ticketId from lupa_list_tickets): the item lines " +
    "({description, priceEur}, the exact prices you paid), the total, the VAT breakdown, the club points earned and accumulated, " +
    "the date, time and till, and the invoice number. Anything that could not be read as an item is returned as raw text in " +
    "unparsedLines, with a warning if the lines do not add up to the total. The payment-card line and the customer number are never returned. " +
    "Needs your Club Lupa token to be stored.",
  descriptions: {
    es:
      "Lee uno de tus propios tickets de Club Lupa completo, a partir de su PDF (ticketId de lupa_list_tickets): las líneas " +
      "({description, priceEur}, los precios exactos que pagaste), el total, el desglose de IVA, los puntos del club conseguidos y acumulados, " +
      "la fecha, la hora y la caja, y el número de factura. Lo que no se pudo leer como artículo se devuelve como texto en bruto en " +
      "unparsedLines, con un aviso si las líneas no suman el total. Nunca se devuelve la línea de la tarjeta de pago ni el número de cliente. " +
      "Necesita que esté guardado tu token de Club Lupa.",
  },
  input: getTicketInput,
  readOnly: true,
  cacheTtlMs: 3_600_000,
  async execute(session, input) {
    const pdf = await session.pdf("getTicketPDF", { ticketId: String(input.ticketId) });
    return { ticketId: input.ticketId, ...parseTicket(extractPdfLines(pdf)) };
  },
});
