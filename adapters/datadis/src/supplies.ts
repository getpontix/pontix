import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";
import type { Contract, Supply } from "./shapes.js";
import type { DatadisSession } from "./session.js";

function describe(supply: Supply): string {
  return supply.address === null ? supply.cups : `${supply.cups} (${supply.address})`;
}

/**
 * The supply a call is about.
 *
 * `cups` may be left out when the account has exactly one supply; with several
 * it must be named, and the error lists them so the next call can.
 */
export function pickSupply(supplies: readonly Supply[], cups: string | undefined): Supply {
  if (supplies.length === 0) {
    throw new PontixError("invalid_input", "This Datadis account has no supply points to read.", { adapterId: ADAPTER_ID });
  }
  if (cups === undefined) {
    const [only] = supplies;
    if (supplies.length === 1 && only !== undefined) return only;
    throw new PontixError(
      "invalid_input",
      `This account has ${supplies.length} supply points; pass "cups" with one of: ${supplies.map(describe).join("; ")}.`,
      { adapterId: ADAPTER_ID },
    );
  }
  const wanted = cups.replace(/\s+/g, "").toUpperCase();
  const found = supplies.find((supply) => supply.cups.toUpperCase() === wanted);
  if (found === undefined) {
    throw new PontixError(
      "invalid_input",
      `No supply point ${cups} on this account. Its supply points are: ${supplies.map(describe).join("; ")}.`,
      { adapterId: ADAPTER_ID },
    );
  }
  return found;
}

export async function selectSupply(session: DatadisSession, cups: string | undefined): Promise<Supply> {
  return pickSupply(await session.supplies(), cups);
}

/**
 * The contract in force on `today` (an ISO date): started, and not yet ended.
 * When none qualifies (a gap, a clock off by a day) the most recent one.
 */
export function currentContract(contracts: readonly Contract[], today: string): Contract | undefined {
  const byStart = [...contracts].sort((a, b) => (b.startDate ?? "").localeCompare(a.startDate ?? ""));
  return (
    byStart.find((contract) => (contract.startDate ?? "") <= today && (contract.endDate === null || contract.endDate >= today)) ?? byStart[0]
  );
}
