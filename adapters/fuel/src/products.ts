import { PontixError } from "@pontix/core/adapter";
import { fold } from "./parse.js";
import { ADAPTER_ID } from "./mappers.js";
import type { Product } from "./shapes.js";

/** Products sold by the kilogram, not the litre: the gases and hydrogen. */
const PER_KILOGRAM = new Set(["GNC", "GNL", "BGNC", "BGNL", "H2", "AMO"]);

export function unitOf(product: Product): "EUR/l" | "EUR/kg" {
  return PER_KILOGRAM.has((product.abbreviation ?? "").toUpperCase()) ? "EUR/kg" : "EUR/l";
}

/**
 * What a person calls a fuel, mapped to the abbreviation the Ministry uses.
 *
 * The list's own names (`Gasóleo A habitual`) are not what anybody types. "95"
 * and "98" mean the E5 grades, the ones every station has; ask for `G95E10`
 * by its code or its name to get the E10 one.
 */
const ALIASES: Readonly<Record<string, string>> = {
  diesel: "GOA",
  "diesel a": "GOA",
  gasoil: "GOA",
  gasoleo: "GOA",
  "gasoleo a": "GOA",
  "gasoleo normal": "GOA",
  "diesel premium": "GOA+",
  "gasoleo premium": "GOA+",
  gasolina: "G95E5",
  gasoline: "G95E5",
  petrol: "G95E5",
  "95": "G95E5",
  sp95: "G95E5",
  "gasolina 95": "G95E5",
  "petrol 95": "G95E5",
  "98": "G98E5",
  sp98: "G98E5",
  "gasolina 98": "G98E5",
  "petrol 98": "G98E5",
  glp: "GLP",
  autogas: "GLP",
  lpg: "GLP",
  cng: "GNC",
  lng: "GNL",
  hidrogeno: "H2",
  hydrogen: "H2",
};

/**
 * Turns what the model was given into one product: its id (`4`), its code
 * (`GOA`), its name, or a plain word like "diesel" or "gasolina 95".
 */
export function resolveProduct(products: readonly Product[], query: string): Product {
  const wanted = fold(query);
  const byAbbreviation = (code: string) => products.find((entry) => fold(entry.abbreviation ?? "") === fold(code));

  const found =
    products.find((entry) => entry.id === query.trim()) ??
    byAbbreviation(wanted) ??
    products.find((entry) => fold(entry.name) === wanted) ??
    (ALIASES[wanted] === undefined ? undefined : byAbbreviation(ALIASES[wanted]));
  if (found !== undefined) return found;

  const partial = products.filter((entry) => fold(entry.name).includes(wanted));
  if (partial.length === 1 && partial[0] !== undefined) return partial[0];

  const choices = (partial.length > 1 ? partial : products).map((entry) => `${entry.abbreviation ?? entry.id} (${entry.name})`).join(", ");
  throw new PontixError(
    "invalid_input",
    `${partial.length > 1 ? "More than one fuel matches" : "No fuel matches"} "${query}". Use an id, a code or a name from fuel_list_products: ${choices}.`,
    { adapterId: ADAPTER_ID },
  );
}
