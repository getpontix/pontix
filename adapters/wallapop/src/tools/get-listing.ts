import { ConduitError, defineTool } from "@conduit/core";
import { z } from "zod";
import { ADAPTER_ID } from "../mappers.js";
import type { WallapopSession } from "../session.js";

export const getListingInput = z.object({
  listingId: z.string().min(1).describe("Identifier returned by wallapop_search_listings"),
});

export const getListing = defineTool<WallapopSession, typeof getListingInput>({
  name: "get_listing",
  description: "Fetch the full detail of a single Wallapop listing by id.",
  input: getListingInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute() {
    throw new ConduitError("not_supported", "get_listing is not implemented yet", {
      adapterId: ADAPTER_ID,
    });
  },
});
