import { defineTool, z } from "@pontix/core/adapter";
import { APPROX_PRICE_NOTE } from "../ids.js";
import { drift, num, rows, text } from "../read.js";
import type { LupaSession } from "../session.js";

const MAX_OFFERS = 200;

export const freshOffersInput = z.object({
  storeId: z.number().int().positive().describe("Store id returned by lupa_find_stores (its `storeId`)"),
});

export interface FreshOffer {
  readonly productId: number;
  readonly name: string;
  readonly imageUrl: string | null;
  /** Whole euros: the API rounds. Never the exact price. */
  readonly approxPriceEur: number | null;
  readonly validFrom: string | null;
  readonly validUntil: string | null;
}

/** `2026-12-10T00:00:00` as `2026-12-10`. */
function day(value: unknown): string | null {
  const read = text(value);
  return read === null ? null : read.slice(0, 10);
}

/** The offers as Lupa lists them, which repeat: each product and validity window is kept once. */
export function toOffers(data: unknown): FreshOffer[] {
  const seen = new Set<string>();
  const offers: FreshOffer[] = [];
  for (const row of rows(data, "fresh offers")) {
    const productId = num(row["ProductId"]);
    const name = text(row["Name"]);
    if (productId === null || name === null) throw drift("fresh offers");
    const offer: FreshOffer = {
      productId,
      name,
      imageUrl: text(row["ImgUrl"]),
      approxPriceEur: num(row["PVP"], true),
      validFrom: day(row["FechaInicio"]),
      validUntil: day(row["FechaFin"]),
    };
    const key = `${productId}|${offer.approxPriceEur}|${offer.validFrom}|${offer.validUntil}`;
    if (seen.has(key)) continue;
    seen.add(key);
    offers.push(offer);
  }
  return offers;
}

export const freshOffersTool = defineTool<LupaSession, typeof freshOffersInput>({
  name: "fresh_offers",
  description:
    "The fresh-food offers (meat, fish, fruit and vegetables) of one Lupa store, from lupa_find_stores' storeId. " +
    "Each offer has the productId, name, image, validity dates and approxPriceEur. " +
    "PRICES ARE APPROXIMATE, rounded to the whole euro by the API (9,95 EUR comes back as 10): use them as a guide, " +
    "not as what the till charges; for exact prices read your own tickets with lupa_get_ticket. Repeated offers are listed once. Needs no account.",
  descriptions: {
    es:
      "Las ofertas de frescos (carne, pescado, fruta y verdura) de una tienda Lupa, con el storeId de lupa_find_stores. " +
      "Cada oferta trae el productId, el nombre, la imagen, las fechas de validez y approxPriceEur. " +
      "LOS PRECIOS SON APROXIMADOS: la API los redondea al euro (9,95 EUR llega como 10); úsalos como orientación, " +
      "no como lo que cobra la caja; para precios exactos lee tus propios tickets con lupa_get_ticket. Las ofertas repetidas salen una sola vez. No necesita cuenta.",
  },
  input: freshOffersInput,
  readOnly: true,
  cacheTtlMs: 3_600_000,
  async execute(session, input) {
    const offers = toOffers(await session.data("getFreshProductsOffers", { storeId: input.storeId }));
    return {
      storeId: input.storeId,
      priceNote: APPROX_PRICE_NOTE,
      total: offers.length,
      offers: offers.slice(0, MAX_OFFERS),
    };
  },
});
