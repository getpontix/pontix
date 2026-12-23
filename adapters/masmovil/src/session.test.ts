import type { AdapterContext, BrowserFetchResult } from "@pontix/core/adapter";
import { describe, expect, it } from "vitest";
import { binary, fakeBrowser, json } from "./__fixtures__/fake-browser.js";
import { ACCOUNTS_FIXTURE, TV_ID, BONUSES_FIXTURE, INVOICES_FIXTURE, PDF_BYTES, PRODUCTS_FIXTURE, USAGE_FIXTURE } from "./__fixtures__/masmovil.js";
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
