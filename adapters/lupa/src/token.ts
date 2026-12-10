import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./ids.js";

/** The card code is 13 digits in what the app issues; a little room keeps a longer one working. */
const CARD_CODE = /^\d{8,20}$/;

function invalid(reason: string): PontixError {
  // The token is never echoed: it is a credential, and the message is shown to a model.
  return new PontixError(
    "invalid_input",
    `The stored Club Lupa token is not usable: ${reason}. Paste the value of the \`token\` request header ` +
      `your own Club Lupa app sends (a JWT, three parts separated by dots) as PONTIX_LUPA_TOKEN or in the control panel.`,
    { adapterId: ADAPTER_ID },
  );
}

/** What a pasted value may carry besides the token: whitespace, quotes, a header name or a Bearer prefix. */
export function cleanToken(raw: string): string {
  return raw
    .trim()
    .replace(/^token\s*:\s*/i, "")
    .replace(/^bearer\s+/i, "")
    .replace(/^["']|["']$/g, "")
    .trim();
}

/**
 * Reads the club card code from the token's `sub` claim.
 *
 * Decode only, never verified: the token is the owner's own and the server is
 * the one that checks its signature. The code is needed because the ticket and
 * coupon calls take it as a parameter.
 */
export function cardCodeFromToken(raw: string): string {
  const token = cleanToken(raw);
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => part === "" || !/^[A-Za-z0-9_-]+$/.test(part))) {
    throw invalid("it is not a JWT");
  }

  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(parts[1] as string, "base64url").toString("utf8"));
  } catch {
    throw invalid("its payload is not JSON");
  }
  if (typeof claims !== "object" || claims === null) throw invalid("its payload is not an object");

  const sub = (claims as Record<string, unknown>)["sub"];
  // Some encoders write a numeric claim as a number.
  const card = typeof sub === "number" && Number.isSafeInteger(sub) ? String(sub) : sub;
  if (typeof card !== "string" || card === "") throw invalid("it has no `sub` claim");
  if (!CARD_CODE.test(card)) throw invalid("its `sub` claim is not a card code");
  return card;
}
