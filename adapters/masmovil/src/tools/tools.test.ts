import type { AdapterContext } from "@pontix/core/adapter";
import { describe, expect, it, vi } from "vitest";
import { ACCOUNTS_FIXTURE, TV_ID, INVOICES_FIXTURE, PDF_BYTES, USAGE_FIXTURE } from "../__fixtures__/masmovil.js";
import { parseAccounts, parseInvoices, parseUsage } from "../parse.js";
import type { MasmovilSession } from "../session.js";
import { getInvoicePdfInput, getInvoicePdfTool } from "./get-invoice-pdf.js";
import { getEnergyConsumptionInput, getEnergyConsumptionTool } from "./get-energy-consumption.js";
import { getEnergyTool } from "./get-energy.js";
import { getPlanInput } from "./get-plan.js";
import { getUsageInput, getUsageTool } from "./get-usage.js";
import { listInvoicesInput, listInvoicesTool } from "./list-invoices.js";
import { listLinesTool } from "./list-lines.js";

const asSession = (parts: Partial<MasmovilSession>): MasmovilSession => parts as MasmovilSession;
const ctx = {} as AdapterContext;

describe("masmovil list_lines", () => {
  it("returns the accounts with the total and the source line", async () => {
    const out = (await listLinesTool.execute(asSession({ lines: async () => parseAccounts(ACCOUNTS_FIXTURE) }), {}, ctx)) as { total: number; attribution: string; accounts: { lines: unknown[] }[] };
    expect(out.total).toBe(2);
    expect(out.accounts[0]?.lines).toHaveLength(4);
    expect(out.attribution).toContain("MásMóvil");
  });
});

describe("masmovil get_usage", () => {
  it("passes the line through, and leaves it out for every line", async () => {
    const usage = vi.fn(async () => [{ subscriptionId: "2001", phoneNumber: "600000001", usage: parseUsage(USAGE_FIXTURE) }]);
    const session = asSession({ usage });
    await getUsageTool.execute(session, getUsageInput.parse({ subscriptionId: "2001" }), ctx);
    await getUsageTool.execute(session, getUsageInput.parse({}), ctx);
    expect(usage).toHaveBeenNthCalledWith(1, "2001");
    expect(usage).toHaveBeenNthCalledWith(2, undefined);
  });

  it("accepts digits or a UUID for a subscription id, and nothing that could change a path", () => {
    for (const schema of [getUsageInput, getPlanInput]) {
      expect(() => schema.parse({ subscriptionId: "12 34" })).toThrow();
      expect(() => schema.parse({ subscriptionId: "../1" })).toThrow();
      expect(() => schema.parse({ subscriptionId: "" })).toThrow();
      expect(() => schema.parse({ subscriptionId: "d0000000-1111-2222-3333-44444444444/" })).toThrow();
      expect(schema.parse({ subscriptionId: TV_ID })).toEqual({ subscriptionId: TV_ID });
      expect(schema.parse({ subscriptionId: "2001" })).toEqual({ subscriptionId: "2001" });
      expect(schema.parse({ subscriptionId: " 2001 " })).toEqual({ subscriptionId: "2001" });
    }
  });
});

describe("masmovil list_invoices", () => {
  it("returns each account's invoices with their count", async () => {
    const invoices = vi.fn(async () => [{ accountId: "1001", list: parseInvoices(INVOICES_FIXTURE) }]);
    const out = (await listInvoicesTool.execute(asSession({ invoices }), listInvoicesInput.parse({ accountId: "1001" }), ctx)) as {
      accounts: { accountId: string; total: number; skipped: number }[];
    };
    expect(invoices).toHaveBeenCalledWith("1001");
    expect(out.accounts).toMatchObject([{ accountId: "1001", total: 1, skipped: 1 }]);
  });

  it("rejects an account id that is not digits", () => {
    expect(() => listInvoicesInput.parse({ accountId: "10a" })).toThrow();
  });
});

describe("masmovil get_invoice_pdf", () => {
  const stored = { name: "masmovil-MC123456789.pdf", mimeType: "application/pdf", size: PDF_BYTES.length, expiresAt: new Date("2026-12-21T00:00:00Z"), url: "https://panel.test/files/abc" };

  it("saves the PDF to the file store and returns the link, never the bytes", async () => {
    const save = vi.fn(async () => stored);
    const invoicePdf = vi.fn(async () => ({ accountId: "1001", invoiceNumber: "MC123456789", bytes: PDF_BYTES }));
    const out = await getInvoicePdfTool.execute(asSession({ invoicePdf }), getInvoicePdfInput.parse({ invoiceNumber: "MC123456789" }), { files: { save } } as unknown as AdapterContext);

    expect(invoicePdf).toHaveBeenCalledWith("MC123456789", undefined);
    expect(save).toHaveBeenCalledWith({ name: "masmovil-MC123456789.pdf", mimeType: "application/pdf", bytes: PDF_BYTES, size: PDF_BYTES.length });
    expect(out).toMatchObject({ accountId: "1001", invoiceNumber: "MC123456789", name: stored.name, size: stored.size, expiresAt: "2026-12-21T00:00:00.000Z", url: stored.url });
    expect(JSON.stringify(out)).not.toContain("%PDF");
  });

  it("validates the invoice number and the account id before anything is asked", () => {
    for (const invoiceNumber of ["", "abc", "MC1", "MC12/../3", "MC 123456", "mc123456789", `M${"1".repeat(40)}`]) {
      expect(() => getInvoicePdfInput.parse({ invoiceNumber }), invoiceNumber).toThrow();
    }
    expect(() => getInvoicePdfInput.parse({ invoiceNumber: "MC123456789", accountId: "x1" })).toThrow();
    expect(getInvoicePdfInput.parse({ invoiceNumber: "MC123456789", accountId: "1001" })).toEqual({ invoiceNumber: "MC123456789", accountId: "1001" });
  });
});

describe("masmovil get_energy", () => {
  it("returns the contracts with their count and the source line", async () => {
    const energy = vi.fn(async () => [{ contractId: "c-900" }]);
    const out = (await getEnergyTool.execute(asSession({ energy } as unknown as Partial<MasmovilSession>), {}, ctx)) as { total: number; attribution: string; contracts: unknown[] };
    expect(out.total).toBe(1);
    expect(out.contracts).toHaveLength(1);
    expect(out.attribution).toContain("MásMóvil Energía");
  });
});

describe("masmovil get_energy_consumption", () => {
  it("passes the supply through, and leaves it out for every supply", async () => {
    const energyConsumption = vi.fn(async () => []);
    const session = asSession({ energyConsumption });
    await getEnergyConsumptionTool.execute(session, getEnergyConsumptionInput.parse({ supplyId: "e-501" }), ctx);
    await getEnergyConsumptionTool.execute(session, getEnergyConsumptionInput.parse({}), ctx);
    expect(energyConsumption).toHaveBeenNthCalledWith(1, "e-501");
    expect(energyConsumption).toHaveBeenNthCalledWith(2, undefined);
  });

  it("accepts only what could be an id in a path", () => {
    for (const supplyId of ["", "../1", "a b", "e/501"]) expect(() => getEnergyConsumptionInput.parse({ supplyId }), supplyId).toThrow();
    expect(getEnergyConsumptionInput.parse({ supplyId: " e-501 " })).toEqual({ supplyId: "e-501" });
  });
});
