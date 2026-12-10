import { defineTool, z } from "@pontix/core/adapter";
import { drift, field, isRow, num, text, type Row } from "../read.js";
import type { LupaSession } from "../session.js";

export const listCouponsInput = z.object({
  include: z
    .enum(["current", "upcoming", "both"])
    .default("current")
    .describe("`current` for the coupons you can use now, `upcoming` for the ones that start later, `both` for the two"),
});

type Period = "current" | "upcoming";

const ENDPOINT: Record<Period, string> = {
  current: "getVouchersAndCouponsV2",
  upcoming: "getVouchersAndCouponsFuture",
};

export interface Coupon {
  readonly period: Period;
  readonly couponId: string | number;
  /** What the coupon gives, as Lupa words it: "1€ de descuento." */
  readonly title: string | null;
  /** The product or condition it applies to. */
  readonly appliesTo: string | null;
  /** "Válido hasta: 16/12/2026", as printed. */
  readonly validity: string | null;
  readonly extra: string | null;
  readonly headerMessage: string | null;
  /** The amount in `Value`, with its `ValueType` as given ("A" and others): what each type means is not documented. */
  readonly value: number | null;
  readonly valueType: string | null;
  /** `YYYY-MM-DD`. */
  readonly expiresOn: string | null;
  readonly stateId: string | number | null;
  readonly imageUrl: string | null;
}

function scalar(value: unknown): string | number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return text(value);
}

/**
 * The vouchers as the list gives them: an array, a lone object (the XML-style
 * list this API sends collapses a single child), or nothing at all.
 */
function vouchers(data: unknown): Row[] {
  const list = field(field(data, "VouchersNewInfoList"), "VouchersNewInfo");
  if (list === undefined || list === null || list === "") return [];
  const items = Array.isArray(list) ? list : [list];
  return items.map((item) => {
    if (!isRow(item)) throw drift("coupon list");
    return item;
  });
}

export function toCoupons(data: unknown, period: Period): Coupon[] {
  // No data, or no vouchers: an empty list, not an error.
  if (data === undefined || data === null) return [];
  if (!isRow(data)) throw drift("coupon list");

  const seen = new Set<string>();
  const coupons: Coupon[] = [];
  for (const row of vouchers(data)) {
    const couponId = scalar(row["IdVoucher"]);
    if (couponId === null) throw drift("coupon list");
    if (seen.has(String(couponId))) continue;
    seen.add(String(couponId));
    coupons.push({
      period,
      couponId,
      title: text(row["Line1"]),
      appliesTo: text(row["Line2"]),
      validity: text(row["Line3"]),
      extra: text(row["Line4"]),
      headerMessage: text(row["HeaderMsg"]),
      value: num(row["Value"], true),
      valueType: text(row["ValueType"]),
      expiresOn: text(row["ExpDate"])?.slice(0, 10) ?? null,
      stateId: scalar(row["IdStateFk"]),
      imageUrl: text(row["ImageUrl"]),
    });
  }
  return coupons;
}

export const listCouponsTool = defineTool<LupaSession, typeof listCouponsInput>({
  name: "list_coupons",
  description:
    "List your own Club Lupa coupons and vouchers: `current` ones you can use now, `upcoming` ones that start later, or `both`. " +
    "Each has a title (such as '1€ de descuento.'), what it applies to, its validity text and expiry date, and its value as Lupa gives it. " +
    "Read-only: activating a coupon is not offered. Needs your Club Lupa token to be stored.",
  descriptions: {
    es:
      "Lista tus propios cupones y vales de Club Lupa: los `current` que puedes usar ahora, los `upcoming` que empiezan más adelante, o `both`. " +
      "Cada uno trae un título (como '1€ de descuento.'), a qué se aplica, su texto de validez y fecha de caducidad, y su valor tal como lo da Lupa. " +
      "Solo lectura: no se ofrece activar cupones. Necesita que esté guardado tu token de Club Lupa.",
  },
  input: listCouponsInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session, input) {
    const periods: Period[] = input.include === "both" ? ["current", "upcoming"] : [input.include];
    const card = session.card();

    const coupons: Coupon[] = [];
    for (const period of periods) {
      coupons.push(...toCoupons(await session.authedData(ENDPOINT[period], { cardId: card }), period));
    }
    coupons.sort((a, b) => (a.expiresOn ?? "9999").localeCompare(b.expiresOn ?? "9999"));
    return { total: coupons.length, coupons };
  },
});
