/** Shaped like the live answers of 2026-12-14. Phone numbers and ids are made up. */

/** A TV line is identified by a UUID, not by digits. */
export const TV_ID = "d0000000-1111-2222-3333-444444444444";

export const ACCOUNTS_FIXTURE = {
  userId: "u-1",
  customerId: "c-1",
  accounts: [
    {
      accountId: "1001",
      contractType: "CONVERGENT",
      billingPeriod: { startDate: "2026-12-01", endDate: "2026-12-31" },
      expectedBillingDate: "2027-01-01",
      subscriptions: [
        { id: "2001", msisdn: "600000001", type: "MOBILE", connectionType: "POSTPAID", status: "ACTIVE" },
        { id: "2002", msisdn: "910000002", type: "LANDLINE", connectionType: "FIBER", status: "ACTIVE" },
        { id: "2004", msisdn: null, type: "INTERNET", connectionType: "FIBER", status: "ACTIVE" },
        { id: TV_ID, msisdn: null, type: "TV", connectionType: "FIBER", status: "ACTIVE" },
      ],
    },
    {
      accountId: "1002",
      contractType: "MOBILE",
      billingPeriod: { startDate: "2026-12-05", endDate: "2027-01-04" },
      expectedBillingDate: "2027-01-05",
      subscriptions: [{ id: "2003", msisdn: "600000003", type: "MOBILE", connectionType: "PREPAID", status: "ACTIVE" }],
    },
  ],
};

export const USAGE_FIXTURE = {
  data: [
    {
      productId: "887",
      productName: "INTERNET 50GB",
      type: "DATA",
      summary: {
        consumed: { amountInMegaBytes: 6456.16 },
        remaining: { amountInMegaBytes: 39405.72 },
        included: { amountInMegaBytes: 51200 },
        consumptionType: "LIMITED",
        sharedDataConsumed: { amountInMegaBytes: 5338.12 },
        expirationDate: "2026-12-21",
        isShared: true,
      },
    },
  ],
  calls: [
    {
      productId: "888",
      productName: "LLAMADAS",
      type: "CALL",
      summary: { consumed: { amountInSeconds: 1734 }, remaining: { amountInSeconds: 0 }, included: { amountInSeconds: 0 }, consumptionType: "UNLIMITED" },
    },
  ],
  sms: [],
};

export const PRODUCTS_FIXTURE = {
  products: [
    {
      id: "P1",
      name: "TARIFA MÁS 50GB",
      productType: "MOBILE",
      status: "UNKNOWN",
      activationDate: "2026-11-22T00:00:00",
      expirationDate: null,
      daysToReset: 7,
      details: { msisdn: "600000001" },
      specification: {
        data: { included: { amountInMegaBytes: 51200 }, type: "LIMITED" },
        voiceAmount: { included: { amountInSeconds: 0 }, type: "UNLIMITED" },
        shareData: false,
      },
    },
  ],
};

export const BONUSES_FIXTURE = {
  data: [
    {
      id: "B1",
      description: "BONO 3GB",
      bonusType: "ONETIME",
      consumption: { included: { amountInMegaBytes: 3200 }, consumed: { amountInMegaBytes: 200 }, remaining: { amountInMegaBytes: 3000 } },
      billingPrice: {
        amount: { grossAmount: 4.96, taxRate: 21, taxAmount: 1.04, netAmount: 6, currencyCode: "EUR", formattedFinalPrice: "6,00 €" },
        prorated: { grossAmount: 1, taxRate: 21, taxAmount: 0.21, netAmount: 1.21, currencyCode: "EUR", formattedFinalPrice: "1,21 €" },
      },
      status: "INACTIVE",
      amountType: "LIMITED",
      deactivatable: false,
    },
  ],
  voice: [{ id: "V1", description: "LLAMADAS INTERNACIONALES", bonusType: "RECURRING", status: "ACTIVE", amountType: "UNLIMITED", deactivatable: true }],
  fixed: [{ id: "F1", description: "FIJO 100 MIN", bonusType: "RECURRING", consumption: { included: { amountInSeconds: 6000 } }, status: "ACTIVE", amountType: "LIMITED" }],
};

export const INVOICES_FIXTURE = {
  invoicesSummaries: [
    {
      invoiceDate: "2026-12-01",
      billingPeriod: { startDate: "2026-11-01", endDate: "2026-11-30" },
      invoicePayDate: "2026-12-05",
      invoiceNumber: "MC123456789",
      invoiceStatus: "PAID",
      invoiceBillingAmount: { grossAmount: 62.3, taxRate: 21, taxAmount: 13.1, netAmount: 75.4, currencyCode: "EUR", formattedFinalPrice: "75,40 €" },
    },
    { invoiceDate: "2026-11-01", invoiceStatus: "PAID" },
  ],
};

export const PDF_BYTES = new TextEncoder().encode("%PDF-1.4\n%fixture\n");
