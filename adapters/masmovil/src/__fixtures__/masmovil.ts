/** Shaped like the live answers of 2026-12-14. Phone numbers and ids are made up. */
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
        { id: "2002", msisdn: "910000002", type: "FIXED", connectionType: "FIBER", status: "ACTIVE" },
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
      consumed: { amountInMegaBytes: 1024.5 },
      remaining: { amountInMegaBytes: 9215.5 },
      included: { amountInMegaBytes: 10240 },
      expirationDate: "2026-12-31T23:59:59Z",
      isShared: false,
    },
    { consumed: { amountInMegaBytes: 5 }, remaining: "UNLIMITED", included: "UNLIMITED", expirationDate: null, isShared: true },
  ],
  calls: [{ consumed: { amountInSeconds: 600 }, remaining: { amountInSeconds: -1 }, included: { amountInSeconds: -1 }, expirationDate: "2026-12-31T23:59:59Z" }],
  sms: [],
};

export const PRODUCTS_FIXTURE = {
  products: [
    {
      id: "P1",
      name: "Tarifa 10 GB",
      productType: "TARIFF",
      status: "ACTIVE",
      activationDate: "2025-01-10",
      expirationDate: null,
      daysToReset: 17,
      specification: { data: 10240, voiceAmount: "UNLIMITED", shareData: false },
    },
  ],
};

export const BONUSES_FIXTURE = {
  data: [{ id: "B1", description: "Bono 5 GB", bonusType: "DATA", consumption: { amountInMegaBytes: 100 }, billingPrice: 3.5, status: "ACTIVE" }],
  voice: [{ id: "V1", description: "Llamadas internacionales", bonusType: "VOICE", status: "ACTIVE" }],
};

export const INVOICES_FIXTURE = {
  invoicesSummaries: [
    {
      invoiceDate: "2026-12-01",
      billingPeriod: { startDate: "2026-11-01", endDate: "2026-11-30" },
      invoicePayDate: "2026-12-05",
      invoiceNumber: "MC123456789",
      invoiceStatus: "PAID",
      invoiceBillingAmount: { grossAmount: 42.1, taxRate: 21, taxAmount: 7.31, netAmount: 34.79, currencyCode: "EUR", formattedFinalPrice: "42,10 €" },
    },
    { invoiceDate: "2026-11-01", invoiceStatus: "PAID" },
  ],
};

export const PDF_BYTES = new TextEncoder().encode("%PDF-1.4\n%fixture\n");
