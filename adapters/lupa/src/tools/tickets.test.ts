import { afterEach, describe, expect, it, vi } from "vitest";
import { CARD, envelope, fakeApi, fakeToken, testContext } from "../__fixtures__/api.js";
import { makePdf, placedContent, receiptPieces } from "../__fixtures__/pdf.js";
import adapter from "../index.js";
import { MAX_PDF_BYTES } from "../pdf.js";
import type { LupaSession } from "../session.js";
import { getTicketInput, getTicketTool } from "./get-ticket.js";
import { listTicketsInput, listTicketsTool, selectTickets, toTickets } from "./list-tickets.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const run = <T>(tool: { execute: (s: LupaSession, i: never, c: never) => Promise<unknown> }, s: LupaSession, input: unknown) =>
  tool.execute(s, input as never, {} as never) as Promise<T>;

const TICKETS = [
  { Id: 301, ClientId: CARD, Date: "2026-11-02", Amount: 25.5, StoreId: 95, SavedAmount: 1.2, SAD: 0, ImageURL: "https://example.test/t/301.png", EstadoSAD: 1 },
  { Id: 303, ClientId: CARD, Date: "2026-12-09", Amount: "12,77", StoreId: "95", SavedAmount: 0, SAD: 0, ImageURL: null, EstadoSAD: 0 },
  { Id: "00302", ClientId: CARD, Date: "2026-12-01T10:00:00", Amount: 8, StoreId: 7, SavedAmount: 0.5, SAD: 1, ImageURL: null, EstadoSAD: 0 },
];

describe("lupa_list_tickets", () => {
  it("maps the rows, keeping an id's leading zeros and leaving the card and the image out", () => {
    const tickets = toTickets(TICKETS);
    expect(tickets[2]).toEqual({ ticketId: "00302", date: "2026-12-01", amountEur: 8, storeId: 7, savedEur: 0.5, sad: 1, sadStatus: 0 });
    expect(tickets[1]).toMatchObject({ ticketId: 303, amountEur: 12.77, storeId: "95" });
    expect(JSON.stringify(tickets)).not.toContain(CARD);
    expect(JSON.stringify(tickets)).not.toContain("example.test");
  });

  it("lists newest first, from a date on, up to the limit, and counts what matched", () => {
    const all = toTickets(TICKETS);
    expect(selectTickets(all, listTicketsInput.parse({})).tickets.map((t) => t.ticketId)).toEqual([303, "00302", 301]);
    expect(selectTickets(all, listTicketsInput.parse({ since: "2026-12-01" })).tickets.map((t) => t.ticketId)).toEqual([303, "00302"]);
    expect(selectTickets(all, listTicketsInput.parse({ limit: 1 }))).toMatchObject({ total: 3, tickets: [{ ticketId: 303 }] });
  });

  it("validates the date: ISO as is, dd/mm/yyyy normalised, anything else a changed shape", () => {
    const withDate = (Date: unknown) => toTickets([{ Id: 1, Date }])[0]?.date;
    expect(withDate("2026-12-09")).toBe("2026-12-09");
    expect(withDate("09/12/2026")).toBe("2026-12-09");
    expect(withDate(null)).toBeNull();
    for (const bad of ["ayer", "2026-02-30", "9/12/26"]) {
      expect(() => withDate(bad)).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    }
  });

  it("reads Spanish money: a comma decimal, and a dotted thousand with no decimals", () => {
    const [ticket] = toTickets([{ Id: 1, Date: "2026-12-09", Amount: "1.234", SavedAmount: "0,50" }]);
    expect(ticket).toMatchObject({ amountEur: 1234, savedEur: 0.5 });
  });

  it("reads no tickets as an empty list, and drift for a row without an id", () => {
    expect(toTickets(null)).toEqual([]);
    expect(toTickets([])).toEqual([]);
    expect(() => toTickets([{ Date: "2026-12-01" }])).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });

  it("asks with the card from the token and the token header, and returns the list", async () => {
    const token = fakeToken();
    const { fetchMock, seen } = fakeApi({ getTickets: () => envelope(TICKETS) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(testContext({ token }));

    const out = await run<{ total: number }>(listTicketsTool, session, listTicketsInput.parse({}));
    expect(out.total).toBe(3);
    const call = seen.at(-1);
    expect(call?.path).toBe("getTickets");
    expect(call?.query.get("cardCode")).toBe(CARD);
    expect(call?.query.get("orderBy")).toBe("date");
    expect(call?.headers["token"]).toBe(token);
  });

  it("refuses with a way forward when no token is stored, without calling the API", async () => {
    const { fetchMock } = fakeApi({});
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(testContext());
    await expect(run(listTicketsTool, session, listTicketsInput.parse({}))).rejects.toMatchObject({ code: "auth_required" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a malformed stored token as invalid_input", async () => {
    const session = await adapter.createSession(testContext({ token: "nope" }));
    await expect(run(listTicketsTool, session, listTicketsInput.parse({}))).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("rejects a badly formed date", () => {
    expect(() => listTicketsInput.parse({ since: "09/12/2026" })).toThrow();
  });
});

describe("lupa_get_ticket", () => {
  const pdf = makePdf([
    placedContent(
      receiptPieces(["C/Example, S/N. Santander", "C.I.F. A00000000", ["PAN", "0,85"], ["TOTAL", "0,85€"], "Tarjeta: ************0000 Aut: 000000(0)   0,85", "09/12/2026 11:07 Caja: 3 Operación: 16"]),
    ),
  ]);

  const pdfResponse = (bytes: Buffer, headers: Record<string, string> = {}) =>
    new Response(new Uint8Array(bytes), { status: 200, headers: { "content-type": "application/pdf", ...headers } });

  it("downloads the PDF with the token and returns the parsed ticket", async () => {
    const token = fakeToken();
    const { fetchMock, seen } = fakeApi({ getTickets: () => envelope(TICKETS), getTicketPDF: () => pdfResponse(pdf) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(testContext({ token }));

    const out = await run<{ ticketId: number; lines: unknown[]; totalEur: number; date: string }>(getTicketTool, session, getTicketInput.parse({ ticketId: 303 }));
    expect(out).toMatchObject({ ticketId: 303, lines: [{ description: "PAN", priceEur: 0.85 }], totalEur: 0.85, date: "2026-12-09" });
    expect(JSON.stringify(out)).not.toMatch(/Tarjeta|\*{4}/);
    expect(seen.at(-1)?.query.get("ticketId")).toBe("303");
    expect(seen.at(-1)?.headers["token"]).toBe(token);
  });

  it("refuses an id that is not in the owner's own list, and makes no PDF request", async () => {
    const { fetchMock, seen } = fakeApi({ getTickets: () => envelope(TICKETS), getTicketPDF: () => pdfResponse(pdf) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(testContext({ token: fakeToken() }));

    await expect(run(getTicketTool, session, { ticketId: 999 })).rejects.toMatchObject({ code: "invalid_input" });
    expect(seen.map((s) => s.path)).not.toContain("getTicketPDF");
  });

  it("reads an id that is in the list, whether given as a string or a number, with the token on both calls", async () => {
    const token = fakeToken();
    const { fetchMock, seen } = fakeApi({ getTickets: () => envelope(TICKETS), getTicketPDF: () => pdfResponse(pdf) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(testContext({ token }));

    await expect(run(getTicketTool, session, { ticketId: "303" })).resolves.toMatchObject({ totalEur: 0.85 });
    const calls = seen.filter((s) => s.path === "getTickets" || s.path === "getTicketPDF");
    expect(calls.map((s) => s.path)).toEqual(["getTickets", "getTicketPDF"]);
    expect(calls.every((s) => s.headers["token"] === token)).toBe(true);
  });

  it("needs the token: without one it is auth_required and nothing is requested", async () => {
    const { fetchMock } = fakeApi({ getTickets: () => envelope(TICKETS), getTicketPDF: () => pdfResponse(pdf) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(testContext());
    await expect(run(getTicketTool, session, { ticketId: 303 })).rejects.toMatchObject({ code: "auth_required" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says so when the API answers with a message instead of a PDF", async () => {
    const { fetchMock } = fakeApi({ getTickets: () => envelope(TICKETS), getTicketPDF: () => envelope({ Message: "El ticket no existe" }) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(testContext({ token: fakeToken() }));

    await expect(run(getTicketTool, session, { ticketId: 303 })).rejects.toMatchObject({
      code: "invalid_input",
      message: expect.stringContaining("El ticket no existe"),
    });
  });

  it("reports a changed shape for an answer that is neither a PDF nor a message", async () => {
    const { fetchMock } = fakeApi({ getTickets: () => envelope(TICKETS), getTicketPDF: () => envelope({ Other: 1 }) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(testContext({ token: fakeToken() }));
    await expect(run(getTicketTool, session, { ticketId: 303 })).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it("refuses a PDF whose declared size is over the cap, and one that arrives over it", async () => {
    const declared = fakeApi({ getTickets: () => envelope(TICKETS), getTicketPDF: () => pdfResponse(pdf, { "content-length": String(MAX_PDF_BYTES + 1) }) });
    vi.stubGlobal("fetch", declared.fetchMock);
    const session = await adapter.createSession(testContext({ token: fakeToken() }));
    await expect(run(getTicketTool, session, { ticketId: 303 })).rejects.toMatchObject({ code: "upstream_changed" });

    const arrived = fakeApi({ getTickets: () => envelope(TICKETS), getTicketPDF: () => pdfResponse(Buffer.alloc(MAX_PDF_BYTES + 1, 0x20)) });
    vi.stubGlobal("fetch", arrived.fetchMock);
    const again = await adapter.createSession(testContext({ token: fakeToken() }));
    await expect(run(getTicketTool, again, { ticketId: 303 })).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it("stops reading, and cancels the stream, once the body is over the cap with no content-length", async () => {
    let pulled = 0;
    let cancelled = false;
    const chunk = new Uint8Array(512 * 1024).fill(0x20);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(chunk); // never ends: a hostile body
      },
      cancel() {
        cancelled = true;
      },
    });
    const { fetchMock } = fakeApi({ getTickets: () => envelope(TICKETS), getTicketPDF: () => new Response(stream, { headers: { "content-type": "application/pdf" } }) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(testContext({ token: fakeToken() }));

    await expect(run(getTicketTool, session, { ticketId: 303 })).rejects.toMatchObject({ code: "upstream_changed", message: expect.stringMatching(/larger than/) });
    expect(cancelled).toBe(true);
    // The cap is 4 chunks of 512 KiB; a few more may have been queued ahead, but nowhere near unbounded.
    expect(pulled).toBeLessThan(10);
  });

  it.each([
    ["application/octet-stream", { "content-type": "application/octet-stream" }],
    ["no content-type", {}],
    ["a wrong content-type", { "content-type": "text/plain" }],
  ])("takes a body that starts with %%PDF- as a PDF whatever it is labelled (%s)", async (_name, headers) => {
    const { fetchMock } = fakeApi({ getTickets: () => envelope(TICKETS), getTicketPDF: () => new Response(new Uint8Array(pdf), { status: 200, headers }) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(testContext({ token: fakeToken() }));
    await expect(run(getTicketTool, session, { ticketId: 303 })).resolves.toMatchObject({ totalEur: 0.85 });
  });

  it("still reads a JSON message when the body is not a PDF, and refuses what is neither", async () => {
    const message = fakeApi({ getTickets: () => envelope(TICKETS), getTicketPDF: () => new Response(envelope({ Message: "El ticket no existe" }), { headers: { "content-type": "application/octet-stream" } }) });
    vi.stubGlobal("fetch", message.fetchMock);
    const session = await adapter.createSession(testContext({ token: fakeToken() }));
    await expect(run(getTicketTool, session, { ticketId: 303 })).rejects.toMatchObject({ code: "invalid_input" });

    const junk = fakeApi({ getTickets: () => envelope(TICKETS), getTicketPDF: () => new Response("<html>") });
    vi.stubGlobal("fetch", junk.fetchMock);
    const again = await adapter.createSession(testContext({ token: fakeToken() }));
    await expect(run(getTicketTool, again, { ticketId: 303 })).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it("passes an unreadable PDF through as upstream_changed", async () => {
    const { fetchMock } = fakeApi({ getTickets: () => envelope(TICKETS), getTicketPDF: () => pdfResponse(makePdf([placedContent([{ x: 1, y: 1, text: "x" }])], { trailer: "/Encrypt 9 0 R" })) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(testContext({ token: fakeToken() }));
    await expect(run(getTicketTool, session, { ticketId: 303 })).rejects.toMatchObject({ code: "upstream_changed", message: expect.stringMatching(/encrypted/) });
  });

  it("only accepts an id that is safe in a query", () => {
    expect(getTicketInput.parse({ ticketId: "00302" }).ticketId).toBe("00302");
    expect(() => getTicketInput.parse({ ticketId: "1&cardCode=2" })).toThrow();
    expect(() => getTicketInput.parse({ ticketId: -1 })).toThrow();
  });
});

describe("the ticket tools", () => {
  it.each([listTicketsTool, getTicketTool])("$name is read-only, about the owner's own data, and has Spanish text", (tool) => {
    expect(tool.readOnly).toBe(true);
    expect(tool.thirdPartyData).toBeUndefined();
    expect(tool.descriptions?.["es"]).toBeTruthy();
  });
});
