import { defineTool, PontixError, z } from "@pontix/core/adapter";
import { ADAPTER_ID } from "../ids.js";
import { drift, field, num, rows, text, type Row } from "../read.js";
import type { LupaSession } from "../session.js";

const MAX_STORES = 50;

export const findStoresInput = z.object({
  city: z.string().trim().min(1).max(80).optional().describe("City or town, any case and accents: 'Santander', 'Torrelavega'"),
  postalCode: z
    .string()
    .trim()
    .regex(/^\d{5}$/, "Five digits")
    .optional()
    .describe("Spanish postal code, five digits: '39001'. Its first two digits are the province"),
  province: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .optional()
    .describe("Province name as Lupa lists it ('Cantabria', 'Valladolid', 'La Rioja') or its number ('39')"),
});

export interface Province {
  readonly id: string;
  readonly name: string;
  readonly region: string | null;
}

export interface Store {
  readonly storeId: number;
  readonly name: string;
  readonly address: string | null;
  readonly postalCode: string | null;
  readonly city: string | null;
  readonly province: string;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly type: string | null;
}

/** For comparing names: no case, no accents, one space between words. */
export function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Lupa wraps these lists as `{ Header: { resultCode }, <List>: [...] }`. A
 * non-zero code with no list is how it says "nothing found", so that reads as
 * empty; a zero code with no list is a changed shape.
 */
function listOf(data: unknown, key: string, what: string): Row[] {
  const list = field(data, key);
  if (Array.isArray(list)) return rows(list, what);
  const code = num(field(field(data, "Header"), "resultCode"));
  if (code !== null && code !== 0) return [];
  throw drift(what);
}

export function toProvinces(data: unknown): Province[] {
  return listOf(data, "ListStoresPrvByDiv", "province list").flatMap((row) => {
    const id = text(row["AddrPrvFk"]);
    const name = text(row["PrName"]);
    if (id === null || name === null) throw drift("province list");
    return [{ id, name, region: text(row["Region"]) }];
  });
}

export function toStores(data: unknown, province: string): Store[] {
  return listOf(data, "ListStoresByCity", "store list").map((row) => {
    const storeId = num(row["IdEnt"]);
    const name = text(row["ShopName"]);
    if (storeId === null || name === null) throw drift("store list");
    return {
      storeId,
      name,
      address: text(row["AddrStrName"]),
      postalCode: text(row["AddrZipcode"]),
      city: text(row["CityName"]),
      province,
      latitude: num(row["LatDec"]),
      longitude: num(row["LngDec"]),
      type: text(row["EntTypeDescr"]),
    };
  });
}

/** Which provinces to ask about: the one named, else the postal code's, else every one Lupa has. */
export function chooseProvinces(provinces: readonly Province[], input: z.infer<typeof findStoresInput>): Province[] {
  if (input.province !== undefined) {
    const wanted = fold(input.province);
    const match = provinces.filter(
      (province) => province.id === input.province || fold(province.name) === wanted || (province.region !== null && fold(province.region) === wanted),
    );
    if (match.length === 0) {
      throw new PontixError(
        "invalid_input",
        `Lupa has no stores in "${input.province}". Provinces with stores: ${provinces.map((province) => province.name).join(", ")}.`,
        { adapterId: ADAPTER_ID },
      );
    }
    return match;
  }
  if (input.postalCode !== undefined) {
    // A Spanish postal code starts with the province number, which is what Lupa numbers its provinces by.
    return provinces.filter((province) => Number(province.id) === Number(input.postalCode?.slice(0, 2)));
  }
  return [...provinces];
}

export function filterStores(stores: readonly Store[], input: z.infer<typeof findStoresInput>): Store[] {
  return stores.filter((store) => {
    if (input.city !== undefined && !fold(store.city ?? "").includes(fold(input.city))) return false;
    if (input.postalCode !== undefined && store.postalCode !== input.postalCode) return false;
    return true;
  });
}

export const findStoresTool = defineTool<LupaSession, typeof findStoresInput>({
  name: "find_stores",
  description:
    "Find Lupa supermarkets by city, postal code and/or province. Give at least one. Returns each store's storeId, name, address, " +
    "postal code, city, province, coordinates and type, and the total. Use the storeId with lupa_fresh_offers. " +
    "Asking by city alone checks every province Lupa is in, which takes a few requests; a postal code or a province is quicker. Needs no account.",
  descriptions: {
    es:
      "Encuentra supermercados Lupa por ciudad, código postal y/o provincia. Indica al menos uno. Devuelve el storeId, el nombre, la dirección, " +
      "el código postal, la ciudad, la provincia, las coordenadas y el tipo de cada tienda, y el total. Usa el storeId con lupa_fresh_offers. " +
      "Buscar solo por ciudad consulta todas las provincias donde está Lupa, con varias peticiones; un código postal o una provincia es más rápido. No necesita cuenta.",
  },
  input: findStoresInput,
  readOnly: true,
  cacheTtlMs: 3_600_000,
  async execute(session, input) {
    if (input.city === undefined && input.postalCode === undefined && input.province === undefined) {
      throw new PontixError("invalid_input", "Give a city, a postal code or a province.", { adapterId: ADAPTER_ID });
    }
    const provinces = chooseProvinces(toProvinces(await session.data("getProvinces")), input);

    const found: Store[] = [];
    for (const province of provinces) {
      const data = await session.data("getStoreByProvince", {
        distRange: "km_5000",
        geoPos: "0;0",
        idDivFk: "000",
        idPrvFk: province.id,
      });
      found.push(...toStores(data, province.name));
    }

    const stores = filterStores(found, input);
    return { total: stores.length, stores: stores.slice(0, MAX_STORES) };
  },
});
