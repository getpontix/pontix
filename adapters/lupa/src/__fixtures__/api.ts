import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { vi } from "vitest";
import { APP_UUID } from "../ids.js";

/** Everything here is made up: no real card, token, ticket or store. */

export const CARD = "9999000000001";

function b64(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** A JWT in the shape the app sends, signed with nothing: the connector never verifies it. */
export function fakeToken(claims: Record<string, unknown> = { iss: "Lupa", sub: CARD, jti: CARD, exp: 4_102_444_800 }): string {
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(claims)}.c2lnbmF0dXJl`;
}

export function testContext(
  credentials: Record<string, string> = {},
  persistCredential: AdapterContext["persistCredential"] = async () => undefined,
): AdapterContext {
  const nope = () => Promise.reject(new Error("no file store in this test"));
  return {
    credentials: Object.freeze(credentials),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential,
    files: { save: nope, list: nope, open: nope },
  };
}

export const envelope = (data: unknown, status = 200): string =>
  JSON.stringify({ Statuscode: status, Statustext: status === 200 ? "Success" : "Error", ...(data === undefined ? {} : { data }) });

export interface Seen {
  readonly path: string;
  readonly query: URLSearchParams;
  readonly headers: Record<string, string>;
}

export type Route = (seen: Seen) => Response | string | object;

/**
 * A stand-in for the API that behaves as the real one was observed to: it
 * answers 418 to a call with no `uuid`, hands an instance id to a caller with
 * none and answers 417 to an id it does not know. The routes answer the rest,
 * by the endpoint's name.
 */
export function fakeApi(routes: Record<string, Route>, options: { knownInstances?: string[] } = {}) {
  const known = new Set(options.knownInstances ?? []);
  let minted = 0;
  const seen: Seen[] = [];

  const fetchMock = vi.fn(async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([name, value]) => [name.toLowerCase(), value]),
    );
    const path = url.pathname.replace("/egapi/api/Lupa/", "");
    seen.push({ path, query: url.searchParams, headers });

    if (headers["uuid"] !== APP_UUID) return new Response(envelope(undefined, 418), { status: 418 });
    const instance = headers["lbinstanceid"];
    if (instance === undefined) {
      minted += 1;
      const id = `00000000-0000-4000-8000-${String(minted).padStart(12, "0")}`;
      known.add(id);
      return new Response(JSON.stringify({ Statuscode: 200, Statustext: "Success", lbinstanceid: id }), { status: 200 });
    }
    if (!known.has(instance)) return new Response(envelope(undefined, 417), { status: 417 });

    const route = routes[path];
    if (route === undefined) return new Response("", { status: 404 });
    const answer = route({ path, query: url.searchParams, headers });
    if (answer instanceof Response) return answer;
    return new Response(typeof answer === "string" ? answer : JSON.stringify(answer), { status: 200 });
  });

  return { fetchMock, seen, known };
}

export const PRODUCT_ROWS = [
  { Id: 101, Name: "ARROZ LARGO EJEMPLO 1 KG", ImageUrl: "https://example.test/p/101.jpg", SmallImageUrl: null, ThumbnailUrl: null },
  { Id: 102, Name: "ARROZ CON LECHE EJEMPLO 250 GRS", ImageUrl: null, SmallImageUrl: "https://example.test/p/102s.jpg", ThumbnailUrl: null },
  { Id: 101, Name: "ARROZ LARGO EJEMPLO 1 KG", ImageUrl: "https://example.test/p/101.jpg", SmallImageUrl: null, ThumbnailUrl: null },
];

export const PRODUCT_DETAIL = {
  Id: 101,
  Name: "ARROZ LARGO EJEMPLO 1 KG",
  ImageUrl: "https://example.test/p/101.jpg",
  AdditionalMessage: null,
  NutritionFacts: ["grasas(20GR)", "hidratos(70GR)"],
  IngredientList: ["Arroz", "  ", "Sal"],
  AdditionalInfo: { StorageCondition: "Lugar seco", ProviderAddress: "C/ Ejemplo 1", ProviderBusinessName: "Ejemplo S.A." },
  AlcoholicVol: null,
  Distinctive: [{ Type: "Producto refrigerado", ImageUrl: "https://example.test/pr.png" }],
  SafetyPrecautions: { Type: null, Info: "Contiene gluten", Icons: null, Messages: ["Conservar en frio"] },
};

export const PROVINCES = {
  Header: { answer: "Success", resultCode: 0 },
  ListStoresPrvByDiv: [
    { AddrPrvFk: "39", EntNo: "2", Region: "Cantabria", PrName: "Cantabria" },
    { AddrPrvFk: "47", EntNo: "1", Region: "Castilla y León", PrName: "Valladolid" },
  ],
};

export const store = (id: string, city: string, zip: string): Record<string, string | number> => ({
  IdCmpFk: id,
  IdDivFk: "000",
  IdEnt: id,
  CityName: city,
  ShopName: `CL.EJEMPLO, ${id} ${zip} ${city}`,
  AddrStrName: `CL.EJEMPLO, ${id}`,
  AddrZipcode: zip,
  LatDec: "43.463305 ",
  LngDec: "-3.811640 ",
  EntTypeDescr: "Super",
  distFromPos: 0,
});

export const STORES_BY_PROVINCE: Record<string, unknown> = {
  "39": { Header: { answer: "Success", resultCode: 0 }, ListStoresByCity: [store("95", "SANTANDER", "39001"), store("216", "CAMPOO DE ENMEDIO", "39213")] },
  "47": { Header: { answer: "Success", resultCode: 0 }, ListStoresByCity: [store("7", "VALLADOLID", "47001")] },
};

export const OFFER_ROWS = [
  { ProductId: 1, Name: "FILETE DE TERNERA, KILO", ImgUrl: "https://example.test/o/1.jpg", PVP: 19, FechaInicio: "2026-12-10T00:00:00", FechaFin: "2026-12-16T00:00:00" },
  { ProductId: 2, Name: "CALABACIN, KILO", ImgUrl: null, PVP: 10, FechaInicio: "2026-12-10T00:00:00", FechaFin: "2026-12-16T00:00:00" },
  { ProductId: 1, Name: "FILETE DE TERNERA, KILO", ImgUrl: "https://example.test/o/1.jpg", PVP: 19, FechaInicio: "2026-12-10T00:00:00", FechaFin: "2026-12-16T00:00:00" },
];
