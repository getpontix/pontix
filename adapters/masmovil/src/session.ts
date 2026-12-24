import { PontixError, type AdapterContext, type AdapterSession, type BrowserPage } from "@pontix/core/adapter";
import { ADAPTER_ID, API, ENERGY_HOME, HOME, USAGE_LINE_TYPES } from "./ids.js";
import { parseAuthToken, parseEnergyConsumption, parseEnergyContracts, parseEnergyInvoice, parseEnergyPriceList, parseMagicLink } from "./parse-energy.js";
import { isPdf, joinPlan, parseAccounts, parseBonuses, parseInvoices, parseProducts, parseUsage } from "./parse.js";
import type { Account, EnergyConsumption, EnergyContractDetail, EnergySupply, EnergySupplyDetail, InvoiceList, Line, Plan, Usage } from "./shapes.js";

/** Without these three the API answers 400: they are what the site's own web app sends. */
export const API_HEADERS = { "x-brand": "masmovil", "x-front-platform": "ecare", accept: "application/json" } as const;

export const MAGIC_LINK_URL = `${API}/credentials-api/magiclinks`;
/** Paths on the energy portal, run on a page of the portal itself (same origin). */
export const EXCHANGE_PATH = "/app/api/auth/magic-link-exchange";
export const ENERGY_CONTRACTS_PATH = "/app/api/energy/contracts";
export type EnergyKind = "electricity" | "gas";
export const priceListPath = (kind: EnergyKind, id: string): string => `/app/api/energy/${kind}/${id}/price-list`;
export const lastInvoicePath = (kind: EnergyKind, id: string): string => `/app/api/energy/${kind}/${id}/last-invoice`;
export const consumptionPath = (id: string): string => `/app/api/energy/electricity/${id}/current-consumption`;

export const ACCOUNTS_URL = `${API}/customers-api/accounts`;
// `consumptions-api` is plural; the other services are singular. That is the API's, not a typo.
export const usageUrl = (subscriptionId: string): string => `${API}/consumptions-api/subscriptions/${subscriptionId}/consumptions`;
export const productsUrl = (subscriptionId: string): string => `${API}/tariff-api/subscription/${subscriptionId}/products`;
export const bonusesUrl = (subscriptionId: string): string => `${API}/sales-api/subscriptions/${subscriptionId}/bonuses`;
export const invoicesUrl = (accountId: string): string => `${API}/billing-api/accounts/${accountId}/invoices`;
export const invoiceDocumentUrl = (accountId: string, invoiceNumber: string): string => `${invoicesUrl(accountId)}/${invoiceNumber}/document`;

/** One line's answer, or why that line alone failed (when the owner asked for every line, one bad line must not hide the rest). */
export type PerLine<T> = ({ readonly subscriptionId: string; readonly phoneNumber: string | null } & T) | { readonly subscriptionId: string; readonly phoneNumber: string | null; readonly error: string };

export interface InvoicePdf {
  readonly accountId: string;
  readonly invoiceNumber: string;
  readonly bytes: Uint8Array;
}

export interface MasmovilSession extends AdapterSession {
  lines(): Promise<readonly Account[]>;
  /** One line when `subscriptionId` is given, otherwise every line of every account. */
  usage(subscriptionId?: string): Promise<readonly PerLine<{ usage: Usage }>[]>;
  plan(subscriptionId?: string): Promise<readonly PerLine<{ plan: Plan }>[]>;
  /** One account when `accountId` is given, otherwise every account. */
  invoices(accountId?: string): Promise<readonly { readonly accountId: string; readonly list: InvoiceList }[]>;
  invoicePdf(invoiceNumber: string, accountId?: string): Promise<InvoicePdf>;
  /** The energy contracts, each supply with its price list and last invoice. */
  energy(): Promise<readonly EnergyContractDetail[]>;
  /** This month's electricity consumption: one supply when `supplyId` is given, otherwise every electricity supply. */
  energyConsumption(supplyId?: string): Promise<readonly EnergyConsumptionOf[]>;
}

export interface EnergyConsumptionOf {
  readonly supplyId: string;
  readonly code: string | null;
  readonly consumption: EnergyConsumption;
}

function error(code: "upstream_unavailable" | "upstream_changed" | "invalid_input" | "rate_limited" | "auth_required", message: string, status?: number): PontixError {
  return new PontixError(code, message, { adapterId: ADAPTER_ID, ...(status === undefined ? {} : { upstreamStatus: status }) });
}

/** Failures that belong to one line or one answer, not to the whole connection: a line may show them while the others answer. */
const LOCAL = new Set<PontixError["code"]>(["upstream_unavailable", "upstream_changed", "invalid_input"]);

/** Turns a non-2xx answer into the connector's error; a 2xx passes. 401 and 403 are the owner's session being over. */
function checkStatus(status: number, what: string, missing: "invalid_input" | "upstream_changed"): void {
  if (status === 401 || status === 403) {
    throw error("auth_required", `MásMóvil did not accept the session while ${what}. Sign in at ${HOME} in the Pontix browser, then ask again.`, status);
  }
  if (status === 429) throw error("rate_limited", `MásMóvil is limiting requests (while ${what}). Try again in a few minutes.`, status);
  if (status === 404) throw error(missing, `MásMóvil has no such thing (HTTP 404) while ${what}.`, status);
  if (status >= 500) throw error("upstream_unavailable", `MásMóvil answered HTTP ${status} while ${what}.`, status);
  if (status < 200 || status >= 300) throw error("upstream_changed", `MásMóvil answered HTTP ${status} while ${what}: the API no longer accepts this request.`, status);
}

/** One page of the real browser on the customer area; the runtime signs its calls to the API with the site's own token. */
class MasmovilPage {
  constructor(private readonly page: BrowserPage) {}

  /**
   * Fetches one URL and returns the answer when it is a 2xx. The runtime already
   * reloaded the page once on a 401 to let the site renew its token, so a 401 or
   * 403 that reaches here is the owner's session being over.
   */
  private async fetch(url: string, what: string, responseType: "text" | "base64", missing: "invalid_input" | "upstream_changed") {
    const result = await this.page.fetch(url, { method: "GET", headers: API_HEADERS, responseType });
    checkStatus(result.status, what, missing);
    return result;
  }

  async json(url: string, what: string, missing: "invalid_input" | "upstream_changed" = "upstream_changed"): Promise<unknown> {
    const result = await this.fetch(url, what, "text", missing);
    try {
      return JSON.parse(result.text);
    } catch {
      throw error("upstream_changed", `MásMóvil did not answer JSON while ${what}.`, result.status);
    }
  }

  async pdf(url: string, what: string): Promise<Uint8Array> {
    const result = await this.fetch(url, what, "base64", "invalid_input");
    const bytes = Buffer.from(result.base64 ?? "", "base64");
    if (!isPdf(bytes)) throw error("upstream_changed", `MásMóvil's invoice document is not a PDF (${what}).`, result.status);
    return bytes;
  }

  /** The one-time link the site itself uses to hand the owner's session to the energy portal. Signed by the runtime like any call to the API. */
  magicLink = async (): Promise<string> => parseMagicLink(await this.json(MAGIC_LINK_URL, "asking for the energy sign-in link"));

  accounts = async (): Promise<Account[]> => parseAccounts(await this.json(ACCOUNTS_URL, "listing the accounts"));

  close(): Promise<void> {
    return this.page.close();
  }
}

/**
 * One page of the real browser on the energy portal, signed in by its own
 * magic-link exchange. The portal's access token lives only in this object, in
 * memory, for one tool call: it is sent as the `authorization` header of this
 * page's same-origin calls (the runtime signs only calls from a yosoymas page, so
 * this header is passed through as given), and is scrubbed from any error text.
 */
class EnergyPage {
  #token = "";
  readonly #secrets: string[] = [];

  constructor(private readonly page: BrowserPage) {}

  #scrub(text: string): string {
    return this.#secrets.reduce((clean, secret) => clean.split(secret).join("[redacted]"), text);
  }

  async #send(path: string, what: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string }) {
    try {
      return await this.page.fetch(path, { ...init, responseType: "text" });
    } catch (caught) {
      if (caught instanceof PontixError) throw new PontixError(caught.code, this.#scrub(caught.message), { adapterId: ADAPTER_ID });
      throw error("upstream_unavailable", `MásMóvil Energía could not be reached while ${what}: ${this.#scrub(caught instanceof Error ? caught.message : String(caught))}`);
    }
  }

  /** Trades the one-time magic link's token for the portal's auth token (kept here, never returned). */
  async signIn(magicLink: string): Promise<void> {
    this.#secrets.push(magicLink);
    const result = await this.#send(EXCHANGE_PATH, "signing in to the energy portal", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ token: magicLink }),
    });
    checkStatus(result.status, "signing in to the energy portal", "upstream_changed");
    this.#token = parseAuthToken(parseText(result.text, "signing in to the energy portal", result.status));
    this.#secrets.push(this.#token);
  }

  /** The answer parsed as JSON; `null` when the portal has nothing there (HTTP 404) and the caller allowed it. */
  async json(path: string, what: string, absent: "error" | "null" = "error"): Promise<unknown> {
    const result = await this.#send(path, what, { method: "GET", headers: { accept: "application/json", authorization: `Bearer ${this.#token}` } });
    if (absent === "null" && result.status === 404) return null;
    checkStatus(result.status, what, "invalid_input");
    return parseText(result.text, what, result.status);
  }

  close(): Promise<void> {
    return this.page.close();
  }
}

function parseText(text: string, what: string, status: number): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw error("upstream_changed", `MásMóvil did not answer JSON while ${what}.`, status);
  }
}

function allLines(accounts: readonly Account[]): Line[] {
  return accounts.flatMap((account) => account.lines);
}

export async function createSession(context: AdapterContext): Promise<MasmovilSession> {
  /** Opens a page on the customer area, runs `use`, and closes the page whatever happens. */
  async function withPage<T>(use: (page: MasmovilPage) => Promise<T>): Promise<T> {
    const browser = context.browser;
    if (browser === undefined) {
      throw new PontixError(
        "not_supported",
        "MásMóvil only answers a signed-in browser, and none is configured. Set PONTIX_LOGIN_CDP_URL (the compose `browser` service).",
        { adapterId: ADAPTER_ID },
      );
    }
    let page: MasmovilPage | undefined;
    try {
      // Opening the page is where the runtime finds out the owner is signed out: it throws `auth_required` on its own.
      page = new MasmovilPage(await browser.open(HOME));
      return await use(page);
    } catch (caught) {
      if (caught instanceof PontixError) throw caught;
      const reason = caught instanceof Error ? caught.message : String(caught);
      throw error("upstream_unavailable", `MásMóvil could not be reached through the browser: ${reason}`);
    } finally {
      // A failed close must never replace the answer or the original error.
      await page?.close().catch(() => undefined);
    }
  }

  /**
   * The lines to read: the one asked for (it must be the owner's), or every line
   * MásMóvil reports usage for. Internet, TV and Amazon Prime lines answer HTTP 502
   * for consumptions, so they are never asked, and naming one is the owner's mistake.
   */
  async function chooseLines(page: MasmovilPage, subscriptionId: string | undefined): Promise<{ lines: Line[]; explicit: boolean }> {
    const lines = allLines(await page.accounts());
    const supported = (line: Line): boolean => USAGE_LINE_TYPES.includes((line.type ?? "").toUpperCase());
    if (subscriptionId === undefined) return { lines: lines.filter(supported), explicit: false };
    const line = lines.find((candidate) => candidate.subscriptionId === subscriptionId);
    if (line === undefined) throw error("invalid_input", `Line ${subscriptionId} is not one of this account's lines; list them with masmovil_list_lines.`);
    if (!supported(line)) {
      throw error("invalid_input", `MásMóvil reports usage and add-ons only for mobile and landline lines; line ${subscriptionId} is of type ${line.type ?? "unknown"}.`);
    }
    return { lines: [line], explicit: true };
  }

  /**
   * Runs `read` for each chosen line. When the owner named one line, its failure
   * is the answer; when it is every line, a failure local to one line is reported
   * on that line, unless every line failed, which is a broken connection and not
   * a set of odd lines.
   */
  async function perLine<T>(page: MasmovilPage, subscriptionId: string | undefined, read: (line: Line) => Promise<T>): Promise<PerLine<T>[]> {
    const { lines, explicit } = await chooseLines(page, subscriptionId);
    const out: PerLine<T>[] = [];
    let firstFailure: PontixError | undefined;
    for (const line of lines) {
      const who = { subscriptionId: line.subscriptionId, phoneNumber: line.phoneNumber };
      try {
        out.push({ ...who, ...(await read(line)) });
      } catch (caught) {
        if (explicit || !(caught instanceof PontixError) || !LOCAL.has(caught.code)) throw caught;
        firstFailure ??= caught;
        out.push({ ...who, error: caught.message });
      }
    }
    if (firstFailure !== undefined && out.every((entry) => "error" in entry)) throw firstFailure;
    return out;
  }

  /**
   * Signs in to the energy portal and runs `use` on it. The magic link comes from
   * a page of the customer area (signed with the site's own token by the runtime);
   * the exchange and the data calls then run on a page of the portal itself, so
   * they are same-origin and need no cross-origin permission. Both pages are
   * closed whatever happens.
   */
  async function withEnergy<T>(use: (page: EnergyPage) => Promise<T>): Promise<T> {
    const magicLink = await withPage((page) => page.magicLink());
    const browser = context.browser as NonNullable<typeof context.browser>; // `withPage` above already refused when there is none
    let page: EnergyPage | undefined;
    try {
      page = new EnergyPage(await browser.open(ENERGY_HOME));
      await page.signIn(magicLink);
      return await use(page);
    } catch (caught) {
      if (caught instanceof PontixError) throw caught;
      const reason = caught instanceof Error ? caught.message : String(caught);
      throw error("upstream_unavailable", `MásMóvil Energía could not be reached through the browser: ${reason}`);
    } finally {
      await page?.close().catch(() => undefined);
    }
  }

  async function readContracts(page: EnergyPage): Promise<ReturnType<typeof parseEnergyContracts>> {
    return parseEnergyContracts(await page.json(ENERGY_CONTRACTS_PATH, "listing the energy contracts"));
  }

  /** One supply with its price list and last invoice; a part that fails on its own is null and named, the rest still answers. */
  async function supplyDetail(page: EnergyPage, kind: EnergyKind, supply: EnergySupply | null): Promise<EnergySupplyDetail | null> {
    if (supply === null) return null;
    const failures: string[] = [];
    const part = async <T>(path: string, what: string, parse: (raw: unknown) => T): Promise<T | null> => {
      try {
        const raw = await page.json(path, `reading the ${what} of the ${kind} supply`, "null");
        return raw === null ? null : parse(raw);
      } catch (caught) {
        if (!(caught instanceof PontixError) || !LOCAL.has(caught.code)) throw caught;
        failures.push(caught.message);
        return null;
      }
    };
    const priceList = await part(priceListPath(kind, supply.id), "price list", parseEnergyPriceList);
    const lastInvoice = await part(lastInvoicePath(kind, supply.id), "last invoice", parseEnergyInvoice);
    return { ...supply, priceList, lastInvoice, ...(failures.length === 0 ? {} : { error: failures.join(" ") }) };
  }

  /** Which account holds an invoice number, when the owner did not say. */
  async function findAccount(page: MasmovilPage, invoiceNumber: string): Promise<string> {
    const accounts = await page.accounts();
    for (const account of accounts) {
      const { invoices } = parseInvoices(await page.json(invoicesUrl(account.accountId), `listing the invoices of account ${account.accountId}`));
      if (invoices.some((invoice) => invoice.invoiceNumber === invoiceNumber)) return account.accountId;
    }
    throw error("invalid_input", `No invoice ${invoiceNumber} on this account; list them with masmovil_list_invoices.`);
  }

  return {
    lines: () => withPage((page) => page.accounts()),
    usage: (subscriptionId) =>
      withPage((page) =>
        perLine(page, subscriptionId, async (line) => ({ usage: parseUsage(await page.json(usageUrl(line.subscriptionId), `reading the usage of line ${line.subscriptionId}`)) })),
      ),
    plan: (subscriptionId) =>
      withPage((page) =>
        perLine(page, subscriptionId, async (line) => {
          const products = parseProducts(await page.json(productsUrl(line.subscriptionId), `reading the plan of line ${line.subscriptionId}`));
          const extra = parseBonuses(await page.json(bonusesUrl(line.subscriptionId), `reading the add-ons of line ${line.subscriptionId}`));
          return { plan: joinPlan(products, extra) };
        }),
      ),
    invoices: (accountId) =>
      withPage(async (page) => {
        const ids = accountId === undefined ? (await page.accounts()).map((account) => account.accountId) : [accountId];
        const out: { accountId: string; list: InvoiceList }[] = [];
        for (const id of ids) {
          out.push({ accountId: id, list: parseInvoices(await page.json(invoicesUrl(id), `listing the invoices of account ${id}`, "invalid_input")) });
        }
        return out;
      }),
    invoicePdf: (invoiceNumber, accountId) =>
      withPage(async (page) => {
        const account = accountId ?? (await findAccount(page, invoiceNumber));
        const bytes = await page.pdf(invoiceDocumentUrl(account, invoiceNumber), `downloading invoice ${invoiceNumber}`);
        return { accountId: account, invoiceNumber, bytes };
      }),
    energy: () =>
      withEnergy(async (page) => {
        const out: EnergyContractDetail[] = [];
        for (const contract of await readContracts(page)) {
          out.push({
            ...contract,
            electricity: await supplyDetail(page, "electricity", contract.electricity),
            gas: await supplyDetail(page, "gas", contract.gas),
          });
        }
        return out;
      }),
    energyConsumption: (supplyId) =>
      withEnergy(async (page) => {
        const supplies = (await readContracts(page)).flatMap((contract) => (contract.electricity === null ? [] : [contract.electricity]));
        const chosen = supplyId === undefined ? supplies : supplies.filter((supply) => supply.id === supplyId);
        if (supplyId !== undefined && chosen.length === 0) {
          throw error("invalid_input", `Supply ${supplyId} is not one of this account's electricity supplies; list them with masmovil_get_energy.`);
        }
        const out: EnergyConsumptionOf[] = [];
        for (const supply of chosen) {
          const consumption = parseEnergyConsumption(await page.json(consumptionPath(supply.id), `reading the consumption of electricity supply ${supply.id}`));
          out.push({ supplyId: supply.id, code: supply.code, consumption });
        }
        return out;
      }),
    async healthcheck(): Promise<void> {
      // Nothing to prove here: the session is the owner's, in the browser, and opening a page at start would hold up every server start.
      // Each tool reports `not_supported`, `auth_required` or `upstream_unavailable` when it cannot reach the account.
    },
    // The same cheap read as masmovil_list_lines. Only `pontix check` runs it (the panel's Test connection), so a signed-out browser shows up there as `auth_required`.
    async verify(): Promise<void> {
      await withPage((page) => page.accounts());
    },
    async close(): Promise<void> {
      // Pages are closed as each call ends; the browser belongs to the runtime.
    },
  };
}
