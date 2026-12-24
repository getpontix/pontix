import type { AdapterContext, BrowserFetchResult } from "@pontix/core/adapter";
import { describe, expect, it } from "vitest";
import { binary, fakeBrowser, json } from "./__fixtures__/fake-browser.js";
import { ENERGY_CONSUMPTION_FIXTURE, ENERGY_CONTRACTS_FIXTURE, ENERGY_INVOICE_FIXTURE, ENERGY_PRICE_LIST_FIXTURE, EXCHANGE_FIXTURE, MAGIC_LINK_FIXTURE, ACCOUNTS_FIXTURE, TV_ID, BONUSES_FIXTURE, INVOICES_FIXTURE, PDF_BYTES, PRODUCTS_FIXTURE, USAGE_FIXTURE } from "./__fixtures__/masmovil.js";
import { API_HEADERS, createSession } from "./session.js";

const contextWith = (browser?: ReturnType<typeof fakeBrowser>): AdapterContext => ({ browser: browser?.host }) as unknown as AdapterContext;

/** Order matters in the fake: the first key a target contains wins, and the document path contains the invoice list's. A test that overrides a route puts it before `...ROUTES`. */
const ROUTES = {
  "/document": binary(PDF_BYTES),
  "/billing-api/accounts/": json(INVOICES_FIXTURE),
  "/consumptions-api/subscriptions/": json(USAGE_FIXTURE),
  "/tariff-api/subscription/": json(PRODUCTS_FIXTURE),
  "/sales-api/subscriptions/": json(BONUSES_FIXTURE),
  "/customers-api/accounts": json(ACCOUNTS_FIXTURE),
};

/** The routes with some replaced: the replacements go first, because the first matching key wins. */
const routesWith = (replacements: Record<string, BrowserFetchResult>): Record<string, BrowserFetchResult> => ({
  ...replacements,
  ...Object.fromEntries(Object.entries(ROUTES).filter(([key]) => !(key in replacements))),
});

const targets = (browser: ReturnType<typeof fakeBrowser>): string[] => browser.pages.flatMap((page) => page.requests.map((request) => request.target));
const code = (error: unknown): string => (error as { code: string }).code;

describe("the requests", () => {
  it("opens the customer area and sends the brand headers on every call, and never an authorization header of its own", async () => {
    const browser = fakeBrowser(ROUTES);
    const session = await createSession(contextWith(browser));
    await session.lines();
    await session.usage("2001");
    await session.plan("2001");
    await session.invoices("1001");
    await session.invoicePdf("MC123456789", "1001");

    expect(browser.pages.every((page) => page.url === "https://yosoymas.masmovil.es/" && page.closed)).toBe(true);
    const requests = browser.pages.flatMap((page) => page.requests);
    expect(requests.length).toBeGreaterThan(5);
    for (const request of requests) {
      expect(request.target.startsWith("https://api-masmovil.masmovil.es/")).toBe(true);
      expect(request.init?.method).toBe("GET");
      expect(request.init?.headers).toEqual(API_HEADERS);
      expect(request.init?.headers).toMatchObject({ "x-brand": "masmovil", "x-front-platform": "ecare", accept: "application/json" });
    }
  });

  it("uses the API's paths, with the plural consumptions service", async () => {
    const browser = fakeBrowser(ROUTES);
    const session = await createSession(contextWith(browser));
    await session.usage("2001");
    await session.plan("2001");
    await session.invoicePdf("MC123456789", "1001");
    expect(targets(browser)).toEqual(
      expect.arrayContaining([
        "https://api-masmovil.masmovil.es/consumptions-api/subscriptions/2001/consumptions",
        "https://api-masmovil.masmovil.es/tariff-api/subscription/2001/products",
        "https://api-masmovil.masmovil.es/sales-api/subscriptions/2001/bonuses",
        "https://api-masmovil.masmovil.es/billing-api/accounts/1001/invoices/MC123456789/document",
      ]),
    );
  });

  it("never calls the customer record, which carries personal data", async () => {
    const browser = fakeBrowser(ROUTES);
    const session = await createSession(contextWith(browser));
    await session.lines();
    await session.usage();
    await session.plan();
    await session.invoices();
    await session.invoicePdf("MC123456789");
    expect(targets(browser).filter((target) => target.includes("/customers-api/customers"))).toEqual([]);
  });

  it("asks for the PDF as base64", async () => {
    const browser = fakeBrowser(ROUTES);
    await (await createSession(contextWith(browser))).invoicePdf("MC123456789", "1001");
    const document = browser.pages[0]?.requests.find((request) => request.target.endsWith("/document"));
    expect(document?.init?.responseType).toBe("base64");
  });
});

describe("usage and plan", () => {
  it("reads every line of every account by default, and one when asked", async () => {
    const all = await (await createSession(contextWith(fakeBrowser(ROUTES)))).usage();
    expect(all.map((line) => line.subscriptionId)).toEqual(["2001", "2002", "2003"]);

    const browser = fakeBrowser(ROUTES);
    const one = await (await createSession(contextWith(browser))).plan("2003");
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({ subscriptionId: "2003", phoneNumber: "600000003", plan: { products: [{ name: "TARIFA MÁS 50GB" }], voiceBonuses: [{ id: "V1" }] } });
    expect(browser.pages).toHaveLength(1);
  });

  it("asks only mobile and landline lines by default, never the internet or TV ones that answer 502", async () => {
    const browser = fakeBrowser(routesWith({ "/subscriptions/2004/": json({}, 502), [`/${TV_ID}/`]: json({}, 502) }));
    const session = await createSession(contextWith(browser));
    await session.usage();
    await session.plan();
    const asked = targets(browser).filter((target) => !target.includes("/customers-api/"));
    expect(asked.some((target) => target.includes("2004") || target.includes(TV_ID))).toBe(false);
    expect(asked.filter((target) => target.includes("/consumptions-api/"))).toHaveLength(3);
  });

  it("refuses a named internet or TV line, whatever its id looks like, without asking the API about it", async () => {
    for (const id of ["2004", TV_ID]) {
      const browser = fakeBrowser(ROUTES);
      const session = await createSession(contextWith(browser));
      for (const failure of [await session.usage(id).catch((error: unknown) => error), await session.plan(id).catch((error: unknown) => error)]) {
        expect(code(failure)).toBe("invalid_input");
        expect((failure as Error).message).toContain("only for mobile and landline lines");
      }
      expect(targets(browser).some((target) => target.includes(id) && !target.includes("/customers-api/"))).toBe(false);
    }
  });

  it("refuses a line that is not the owner's without asking the API about it", async () => {
    const browser = fakeBrowser(ROUTES);
    const failure = await (await createSession(contextWith(browser))).usage("9999").catch((error: unknown) => error);
    expect(code(failure)).toBe("invalid_input");
    expect(targets(browser).some((target) => target.includes("9999"))).toBe(false);
  });

  it("reports a line that fails on that line while the others answer, but throws when every line failed", async () => {
    const oneBad = fakeBrowser(routesWith({ "/consumptions-api/subscriptions/2002/": json({}, 500) }));
    const mixed = await (await createSession(contextWith(oneBad))).usage();
    expect(mixed.map((line) => ("error" in line ? "error" : "usage"))).toEqual(["usage", "error", "usage"]);

    const allBad = fakeBrowser(routesWith({ "/consumptions-api/subscriptions/": json({ message: "?" }) }));
    const failure = await (await createSession(contextWith(allBad))).usage().catch((error: unknown) => error);
    expect(code(failure)).toBe("upstream_changed");
  });

  it("does not hide a lost session behind one line", async () => {
    const browser = fakeBrowser(routesWith({ "/consumptions-api/subscriptions/2002/": json({}, 401) }));
    const failure = await (await createSession(contextWith(browser))).usage().catch((error: unknown) => error);
    expect(code(failure)).toBe("auth_required");
  });
});

describe("invoices and the PDF", () => {
  it("lists the invoices of every account by default, and of one when asked", async () => {
    const all = await (await createSession(contextWith(fakeBrowser(ROUTES)))).invoices();
    expect(all.map((entry) => entry.accountId)).toEqual(["1001", "1002"]);
    const one = await (await createSession(contextWith(fakeBrowser(ROUTES)))).invoices("1002");
    expect(one).toHaveLength(1);
    expect(one[0]?.list.invoices[0]?.invoiceNumber).toBe("MC123456789");
  });

  it("returns the PDF bytes, and finds the account itself when it is not given", async () => {
    const browser = fakeBrowser(ROUTES);
    const pdf = await (await createSession(contextWith(browser))).invoicePdf("MC123456789");
    expect(Buffer.from(pdf.bytes).toString("latin1")).toBe(Buffer.from(PDF_BYTES).toString("latin1"));
    expect(pdf).toMatchObject({ accountId: "1001", invoiceNumber: "MC123456789" });
    expect(targets(browser).at(-1)).toBe("https://api-masmovil.masmovil.es/billing-api/accounts/1001/invoices/MC123456789/document");
  });

  it("refuses an invoice number no account has", async () => {
    const failure = await (await createSession(contextWith(fakeBrowser(ROUTES)))).invoicePdf("ZZ999999").catch((error: unknown) => error);
    expect(code(failure)).toBe("invalid_input");
  });

  it("throws upstream_changed when the document is not a PDF, however it is labelled", async () => {
    const html = new TextEncoder().encode("<html>login</html>");
    const browser = fakeBrowser(routesWith({ "/document": binary(html) }));
    const failure = await (await createSession(contextWith(browser))).invoicePdf("MC123456789", "1001").catch((error: unknown) => error);
    expect(code(failure)).toBe("upstream_changed");
    const empty = fakeBrowser(routesWith({ "/document": { status: 200, contentType: "application/json", text: "" } }));
    expect(code(await (await createSession(contextWith(empty))).invoicePdf("MC123456789", "1001").catch((error: unknown) => error))).toBe("upstream_changed");
  });
});

describe("errors", () => {
  const failWith = (status: number) => async () => {
    const session = await createSession(contextWith(fakeBrowser({ "/customers-api/accounts": json({}, status) })));
    return session.lines().catch((error: unknown) => error as { code: string; upstreamStatus?: number; message: string });
  };

  it.each([
    [401, "auth_required"],
    [403, "auth_required"],
    [429, "rate_limited"],
    [404, "upstream_changed"],
    [400, "upstream_changed"],
    [500, "upstream_unavailable"],
    [503, "upstream_unavailable"],
  ])("maps HTTP %i to %s and keeps the status", async (status, expected) => {
    const error = (await failWith(status)()) as { code: string; upstreamStatus: number };
    expect(error.code).toBe(expected);
    expect(error.upstreamStatus).toBe(status);
  });

  it("tells the owner where to sign in when the session is over", async () => {
    expect(((await failWith(401)()) as { message: string }).message).toContain("https://yosoymas.masmovil.es/");
  });

  it("treats a 404 on a named invoice or account as the owner's mistake", async () => {
    const browser = fakeBrowser(routesWith({ "/document": { status: 404, contentType: null, text: "" }, "/billing-api/accounts/": { status: 404, contentType: null, text: "" } }));
    const session = await createSession(contextWith(browser));
    expect(code(await session.invoicePdf("MC123456789", "1001").catch((error: unknown) => error))).toBe("invalid_input");
    expect(code(await session.invoices("1001").catch((error: unknown) => error))).toBe("invalid_input");
  });

  it("throws upstream_changed on a 200 that is not JSON", async () => {
    const browser = fakeBrowser({ "/customers-api/accounts": { status: 200, contentType: "text/html", text: "<html>" } });
    expect(code(await (await createSession(contextWith(browser))).lines().catch((error: unknown) => error))).toBe("upstream_changed");
  });

  it("reports not_supported without a browser, and wraps a browser failure as upstream_unavailable", async () => {
    expect(code(await (await createSession(contextWith())).lines().catch((error: unknown) => error))).toBe("not_supported");
    const broken = { browser: { open: async () => Promise.reject(new Error("cdp closed")) } } as unknown as AdapterContext;
    expect(code(await (await createSession(broken)).lines().catch((error: unknown) => error))).toBe("upstream_unavailable");
  });

  it("lets the runtime's own auth_required through untouched", async () => {
    const { PontixError } = await import("@pontix/core/adapter");
    const signedOut = { browser: { open: async () => Promise.reject(new PontixError("auth_required", "sign in")) } } as unknown as AdapterContext;
    expect(code(await (await createSession(signedOut)).lines().catch((error: unknown) => error))).toBe("auth_required");
  });
});

describe("verify (what Test connection runs)", () => {
  it("reads the accounts once, as masmovil_list_lines does, and closes the page", async () => {
    const browser = fakeBrowser(ROUTES);
    await (await createSession(contextWith(browser))).verify?.();
    expect(targets(browser)).toEqual([expect.stringContaining("/customers-api/accounts")]);
    expect(browser.pages.every((page) => page.closed)).toBe(true);
  });

  it("is auth_required when the browser is signed out", async () => {
    const { PontixError } = await import("@pontix/core/adapter");
    const signedOut = { browser: { open: async () => Promise.reject(new PontixError("auth_required", "sign in")) } } as unknown as AdapterContext;
    expect(code(await (await createSession(signedOut)).verify?.().catch((error: unknown) => error))).toBe("auth_required");
  });

  it("is not_supported without a browser", async () => {
    expect(code(await (await createSession(contextWith())).verify?.().catch((error: unknown) => error))).toBe("not_supported");
  });

  it("is upstream_changed when the accounts come back in a different shape", async () => {
    const browser = fakeBrowser(routesWith({ "/customers-api/accounts": json({ unexpected: true }) }));
    expect(code(await (await createSession(contextWith(browser))).verify?.().catch((error: unknown) => error))).toBe("upstream_changed");
  });

  it("is left out of the healthcheck, so a server start opens no page", async () => {
    const browser = fakeBrowser(ROUTES);
    await (await createSession(contextWith(browser))).healthcheck();
    expect(browser.pages).toEqual([]);
  });
});

describe("energy", () => {
  const ENERGY_ROUTES = {
    "/credentials-api/magiclinks": json(MAGIC_LINK_FIXTURE),
    "/magic-link-exchange": json(EXCHANGE_FIXTURE),
    "/energy/contracts": json(ENERGY_CONTRACTS_FIXTURE),
    "/price-list": json(ENERGY_PRICE_LIST_FIXTURE),
    "/last-invoice": json(ENERGY_INVOICE_FIXTURE),
    "/current-consumption": json(ENERGY_CONSUMPTION_FIXTURE),
  };
  const energyRoutes = (replacements: Record<string, BrowserFetchResult> = {}): Record<string, BrowserFetchResult> => ({ ...ENERGY_ROUTES, ...replacements });

  it("asks for the magic link on the customer area and does everything else on a page of the energy portal", async () => {
    const browser = fakeBrowser(energyRoutes());
    const session = await createSession(contextWith(browser));
    await session.energy();

    expect(browser.pages.map((page) => page.url)).toEqual(["https://yosoymas.masmovil.es/", "https://nuevosservicios.masmovil.es/app/"]);
    expect(browser.pages.every((page) => page.closed)).toBe(true);
    const [home, energy] = browser.pages;
    expect(home?.requests).toHaveLength(1);
    expect(home?.requests[0]?.target).toBe("https://api-masmovil.masmovil.es/credentials-api/magiclinks");
    expect(home?.requests[0]?.init?.headers).toEqual(API_HEADERS);
    // Same-origin paths only on the portal: no absolute URL, so nothing cross-origin.
    expect(energy?.requests.every((request) => request.target.startsWith("/app/api/"))).toBe(true);
    expect(energy?.requests[0]).toMatchObject({ target: "/app/api/auth/magic-link-exchange", init: { method: "POST", body: JSON.stringify({ token: "magic-link-secret-1" }) } });
  });

  it("sends the portal's own access token as the authorization of its calls, and never on the exchange", async () => {
    const browser = fakeBrowser(energyRoutes());
    const session = await createSession(contextWith(browser));
    await session.energy();
    const [exchange, ...data] = browser.pages[1]?.requests ?? [];
    expect(exchange?.init?.headers).not.toHaveProperty("authorization");
    expect(data.length).toBe(5);
    for (const request of data) {
      expect(request.init?.method).toBe("GET");
      expect(request.init?.headers).toMatchObject({ authorization: "Bearer energy-access-secret-2" });
    }
  });

  it("returns each supply with its price list and last invoice", async () => {
    const session = await createSession(contextWith(fakeBrowser(energyRoutes())));
    const [contract] = await session.energy();
    expect(contract).toMatchObject({
      contractId: "c-900",
      town: "Villaejemplo",
      electricity: { id: "e-501", priceList: { name: "Tarifa Ejemplo", telcoDiscountAmount: 5 }, lastInvoice: { totalAmount: 41.5, paymentState: "PAID" } },
      gas: { id: "g-601", priceList: { code: "PL-1" }, lastInvoice: { period: "NOVEMBER" } },
    });
  });

  it("reports a supply without an invoice as null, and one part that failed on its own beside the rest", async () => {
    const noInvoice = await createSession(contextWith(fakeBrowser(energyRoutes({ "/last-invoice": { status: 404, contentType: null, text: "" } }))));
    expect((await noInvoice.energy())[0]?.electricity).toMatchObject({ lastInvoice: null, priceList: { code: "PL-1" } });
    expect((await noInvoice.energy())[0]?.electricity).not.toHaveProperty("error");

    const broken = await createSession(contextWith(fakeBrowser(energyRoutes({ "/price-list": json([]) }))));
    const electricity = (await broken.energy())[0]?.electricity;
    expect(electricity).toMatchObject({ priceList: null, lastInvoice: { totalAmount: 41.5 } });
    expect(electricity?.error).toContain("price list");
  });

  it("reads the daily consumption of every electricity supply, or of the one named, and refuses one that is not theirs", async () => {
    const browser = fakeBrowser(energyRoutes());
    const session = await createSession(contextWith(browser));
    const all = await session.energyConsumption();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ supplyId: "e-501", consumption: { totalKWh: 12.5, days: [{ day: 1, kWh: 7.25 }, { day: 2 }] } });
    expect(targets(browser)).toContain("/app/api/energy/electricity/e-501/current-consumption");
    expect(await session.energyConsumption("e-501")).toHaveLength(1);
    await expect(session.energyConsumption("e-999")).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("is auth_required when the customer area refuses the session or the exchange is refused", async () => {
    const signedOut = await createSession(contextWith(fakeBrowser(energyRoutes({ "/credentials-api/magiclinks": { status: 401, contentType: null, text: "" } }))));
    await expect(signedOut.energy()).rejects.toMatchObject({ code: "auth_required" });
    const refused = await createSession(contextWith(fakeBrowser(energyRoutes({ "/magic-link-exchange": { status: 403, contentType: null, text: "" } }))));
    await expect(refused.energyConsumption()).rejects.toMatchObject({ code: "auth_required" });
  });

  it("is upstream_changed when the exchange answers no access token", async () => {
    const session = await createSession(contextWith(fakeBrowser(energyRoutes({ "/magic-link-exchange": json({}) }))));
    await expect(session.energy()).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it("never lets either secret out in an error, even when the browser's own error echoes the header", async () => {
    const browser = fakeBrowser(energyRoutes());
    const host = browser.host;
    const echoing = {
      async open(url: string) {
        const page = await host.open(url);
        if (!url.includes("nuevosservicios")) return page;
        return {
          url: page.url,
          close: () => page.close(),
          async fetch(target: string, init?: Parameters<typeof page.fetch>[1]) {
            if (target.includes("/energy/contracts")) throw new Error(`fetch failed with ${JSON.stringify(init?.headers)} and magic-link-secret-1`);
            return page.fetch(target, init);
          },
        };
      },
    };
    const session = await createSession({ browser: echoing } as unknown as AdapterContext);
    const failure = await session.energy().catch((caught: unknown) => caught as Error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).not.toContain("energy-access-secret-2");
    expect((failure as Error).message).not.toContain("magic-link-secret-1");
    expect((failure as Error).message).toContain("redacted");
  });

  it("is not_supported without a browser", async () => {
    await expect((await createSession(contextWith())).energy()).rejects.toMatchObject({ code: "not_supported" });
  });
});
