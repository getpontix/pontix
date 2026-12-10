import { drift, field, isRow, num, strings, text, type Row } from "./read.js";

/** What the product tools promise. A price is never part of it: the product endpoints carry none. */
export interface ProductSummary {
  readonly id: number;
  readonly name: string;
  readonly imageUrl: string | null;
}

export interface ProductDetail extends ProductSummary {
  /** Lines such as "grasas(20GR)", as the label gives them. */
  readonly nutritionFacts: string[];
  readonly ingredients: string[];
  readonly storage: string | null;
  readonly provider: { readonly name: string | null; readonly address: string | null } | null;
  readonly alcoholicVol: string | null;
  /** Labels such as "Producto refrigerado". */
  readonly distinctive: string[];
  readonly safetyPrecautions: string[];
  readonly additionalMessage: string | null;
}

export function toProductSummary(row: Row): ProductSummary {
  const id = num(row["Id"]);
  const name = text(row["Name"]);
  if (id === null || name === null) throw drift("product");
  return { id, name, imageUrl: text(row["ImageUrl"]) ?? text(row["SmallImageUrl"]) ?? text(row["ThumbnailUrl"]) };
}

/** `[{ Type }]` or `["Type"]`, as a list of labels. */
function labels(value: unknown): string[] {
  if (!Array.isArray(value)) return strings(value);
  return value.flatMap((item) => {
    const label = isRow(item) ? text(item["Type"]) : text(item);
    return label === null ? [] : [label];
  });
}

export function toProductDetail(payload: unknown): ProductDetail {
  if (!isRow(payload)) throw drift("product detail");
  const summary = toProductSummary(payload);
  const info = payload["AdditionalInfo"];
  const providerName = text(field(info, "ProviderBusinessName"));
  const providerAddress = text(field(info, "ProviderAddress"));
  const safety = payload["SafetyPrecautions"];
  const alcohol = payload["AlcoholicVol"];

  return {
    ...summary,
    nutritionFacts: strings(payload["NutritionFacts"]),
    ingredients: strings(payload["IngredientList"]),
    storage: text(field(info, "StorageCondition")),
    provider: providerName === null && providerAddress === null ? null : { name: providerName, address: providerAddress },
    alcoholicVol: typeof alcohol === "number" ? String(alcohol) : text(alcohol),
    distinctive: labels(payload["Distinctive"]),
    safetyPrecautions: [
      ...strings(field(safety, "Type")),
      ...strings(field(safety, "Info")),
      ...strings(field(safety, "Messages")),
    ],
    additionalMessage: text(payload["AdditionalMessage"]),
  };
}
