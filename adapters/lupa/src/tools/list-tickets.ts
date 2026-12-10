import { defineTool, z } from "@pontix/core/adapter";
import { drift, isoDay, num, rows, text } from "../read.js";
import type { LupaSession } from "../session.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export const listTicketsInput = z.object({
  limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT).describe(`Most tickets to return, newest first, at most ${MAX_LIMIT}`),
  since: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD")
    .optional()
    .describe("Only tickets on or after this date, YYYY-MM-DD"),
});

export interface TicketSummary {
  /** Pass it to lupa_get_ticket. */
  readonly ticketId: string | number;
  /** `YYYY-MM-DD`. */
  readonly date: string | null;
  readonly amountEur: number | null;
  readonly storeId: number | string | null;
  readonly savedEur: number | null;
  /** Lupa's own fields for the ticket's digital-receipt state, as given: their meaning is not documented. */
  readonly sad: string | number | null;
  readonly sadStatus: string | number | null;
}

/** A string stays a string (an id may have leading zeros), a number stays a number. */
function scalar(value: unknown): string | number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return text(value);
}

export function toTickets(data: unknown): TicketSummary[] {
  return rows(data, "ticket list").map((row) => {
    const ticketId = scalar(row["Id"]);
    if (ticketId === null) throw drift("ticket list");
    return {
      ticketId,
      date: isoDay(row["Date"], "ticket list"),
      amountEur: num(row["Amount"], true),
      storeId: scalar(row["StoreId"]),
      savedEur: num(row["SavedAmount"], true),
      sad: scalar(row["SAD"]),
      sadStatus: scalar(row["EstadoSAD"]),
    };
  });
}

/** Newest first (a date that is missing sorts last), optionally from a date on, trimmed to the limit. */
export function selectTickets(tickets: readonly TicketSummary[], input: z.infer<typeof listTicketsInput>) {
  const kept = tickets
    .filter((ticket) => input.since === undefined || (ticket.date !== null && ticket.date >= input.since))
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  return { total: kept.length, tickets: kept.slice(0, input.limit) };
}

export const listTicketsTool = defineTool<LupaSession, typeof listTicketsInput>({
  name: "list_tickets",
  description:
    "List your own Club Lupa tickets (purchases), newest first: ticketId, date, amount in EUR, storeId and the amount saved. " +
    "Use the ticketId with lupa_get_ticket for the lines. Needs your Club Lupa token to be stored.",
  descriptions: {
    es:
      "Lista tus propios tickets (compras) de Club Lupa, el más reciente primero: ticketId, fecha, importe en EUR, storeId y el importe ahorrado. " +
      "Usa el ticketId con lupa_get_ticket para ver las líneas. Necesita que esté guardado tu token de Club Lupa.",
  },
  input: listTicketsInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session, input) {
    const data = await session.authedData("getTickets", { cardCode: session.card(), orderBy: "date" });
    return selectTickets(toTickets(data), input);
  },
});
