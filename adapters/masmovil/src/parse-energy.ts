import { apiId, changed, isObj, num, str, type Obj } from "./parse.js";
import type { EnergyConsumption, EnergyContract, EnergyDay, EnergyInvoice, EnergyPriceList, EnergySupply } from "./shapes.js";

function supply(raw: unknown, what: string): EnergySupply | null {
  if (raw === null || raw === undefined) return null;
  if (!isObj(raw)) throw changed(what);
  return { id: apiId(raw["id"], what), code: str(raw["code"]), state: str(raw["state"]), productType: str(raw["productType"]) };
}

/** `/app/api/energy/contracts`. The portal's own link to the customer area (`customersAppUrl`) is not read. */
export function parseEnergyContracts(raw: unknown): EnergyContract[] {
  if (!Array.isArray(raw)) throw changed("energy contract list");
  return raw.map((entry: unknown) => {
    if (!isObj(entry)) throw changed("energy contract list");
    const place: Obj = isObj(entry["location"]) ? entry["location"] : {};
    return {
      contractId: apiId(entry["id"], "energy contract list"),
      address: str(place["address"]),
      town: str(place["town"]),
      postalCode: str(place["postalCode"]),
      province: str(place["stateName"]),
      electricity: supply(entry["electricity"], "energy contract list"),
      gas: supply(entry["gas"], "energy contract list"),
    };
  });
}

export function parseEnergyPriceList(raw: unknown): EnergyPriceList {
  if (!isObj(raw)) throw changed("energy price list");
  return {
    code: str(raw["code"]),
    name: str(raw["name"]),
    kind: str(raw["priceListKind"]),
    hasTelcoDiscount: typeof raw["hasTelcoDiscount"] === "boolean" ? raw["hasTelcoDiscount"] : null,
    telcoDiscountAmount: num(raw["telcoDiscountAmount"]),
  };
}

export function parseEnergyInvoice(raw: unknown): EnergyInvoice {
  if (!isObj(raw)) throw changed("energy invoice");
  return {
    totalAmount: num(raw["totalAmount"]),
    period: str(raw["period"]),
    startDate: str(raw["startDate"]),
    endDate: str(raw["endDate"]),
    paymentState: str(raw["paymentState"]),
  };
}

export function parseEnergyConsumption(raw: unknown): EnergyConsumption {
  if (!isObj(raw) || !Array.isArray(raw["days"])) throw changed("energy consumption");
  const days: EnergyDay[] = raw["days"].filter(isObj).map((day) => ({
    day: num(day["day"]),
    weekday: str(day["dayAbbreviature"]),
    kWh: num(day["consumption"]),
    accuracy: str(day["accuracy"]),
  }));
  return { month: str(raw["month"]), monthLabel: str(raw["monthLabel"]), daysInMonth: num(raw["daysInMonth"]), totalKWh: num(raw["totalConsumption"]), days };
}

/**
 * `magic-link-exchange`'s answer: only `authToken` is read, never returned or logged. It is the token the portal's own app
 * sends as `Authorization: Bearer` (observed live); the answer's `accessToken` is a different token the app does not use for data.
 */
export function parseAuthToken(raw: unknown): string {
  const token = isObj(raw) ? str(raw["authToken"]) : null;
  if (token === null) throw changed("energy sign-in");
  return token;
}

/**
 * `credentials-api/magiclinks`'s answer. Its `value` is not the token itself but
 * a link (`https://<auth host>/v1/<id>?token=<token>`) that the site's page puts
 * in the energy portal's address; the exchange wants only that `token` parameter.
 * The link is never opened, only read, and only the token is returned.
 */
export function parseMagicLink(raw: unknown): string {
  const value = isObj(raw) ? str(raw["value"]) : null;
  if (value === null) throw changed("energy magic link");
  let token: string | null = null;
  try {
    const link = new URL(value);
    if (link.protocol === "https:") token = link.searchParams.get("token");
  } catch {
    // Not a link: the shape changed.
  }
  if (token === null || token === "") throw changed("energy magic link");
  return token;
}
