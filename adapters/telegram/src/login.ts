import type { LoginIO } from "@pontix/core/adapter";
import type { TelegramBackend } from "./port.js";

export const TERMS_URL = "https://core.telegram.org/api/terms";
export const CREDENTIALS_URL = "https://my.telegram.org";

/**
 * Shown before anything touches Telegram. The two short quotations are from
 * the API Terms of Service as fetched on 2026-11-24 (section 1.5 and section
 * 4.2); everything else is a plain-language summary, not a quotation.
 */
export const RISK_NOTICE = [
  "Before you connect Telegram, read this.",
  "",
  "- This connector is for personal use of your OWN account only.",
  `- Telegram's API Terms of Service (${TERMS_URL}) restrict how data from its platform may be used. ` +
    'Section 1.5 refers to "the development, enhancement or deployment of artificial intelligence", ' +
    "and giving your chats to an AI service may fall under it.",
  '- If Telegram finds a breach, section 4.2 says it may "discontinue your access to Telegram API": ' +
    "your api_id can be revoked, and the account may be limited.",
  "- The messages in your chats are also other people's data. Reading them out to an AI service is your decision and your responsibility.",
  "- The connector is read-only: it never sends, edits, deletes or marks anything as read.",
  "- The session it stores is equivalent to full access to your account. Keep it secret.",
  "- No warranty. You use this at your own risk.",
].join("\n");

export const REFUSED = "Not accepted. Nothing was contacted and nothing was stored.";

/**
 * `pontix login telegram`: notice, then api credentials, then QR sign-in.
 *
 * Returns only the fields to keep; the CLI stores them. A secret is read with
 * `secret: true` and is never printed.
 */
export async function runTelegramLogin(
  io: LoginIO,
  current: Readonly<Record<string, string | undefined>>,
  backend: TelegramBackend,
): Promise<Readonly<Record<string, string>>> {
  io.say(RISK_NOTICE);
  if (!(await io.confirm("Do you accept this and want to continue? (y/N)"))) {
    throw new Error(REFUSED);
  }

  let apiId = current["apiId"];
  let apiHash = current["apiHash"];
  const missing = apiId === undefined || apiId === "" || apiHash === undefined || apiHash === "";
  if (missing) {
    io.say(
      `You need your own api_id and api_hash. Get them at ${CREDENTIALS_URL}: sign in, open "API development tools" and create an app.`,
    );
  }
  if (apiId === undefined || apiId === "") {
    apiId = (await io.ask("api_id (a number):")).trim();
  }
  if (!/^[1-9]\d{0,15}$/.test(apiId)) {
    throw new Error("The api_id must be a positive whole number.");
  }
  if (apiHash === undefined || apiHash === "") {
    apiHash = (await io.ask("api_hash:", { secret: true })).trim();
  }
  if (apiHash === "") throw new Error("The api_hash cannot be empty.");

  io.say("In Telegram on your phone: Settings > Devices > Link Desktop Device, then scan the code below. It refreshes every few seconds.");
  const session = await backend.loginByQr({
    apiId: Number(apiId),
    apiHash,
    onUrl: (url) => io.showQr(url),
    password: () => io.ask("Two-step verification password:", { secret: true }),
    onInvalidPassword: () => io.say("That password was not accepted. Try again."),
    signal: io.signal,
  });
  if (session === "") throw new Error("Telegram signed in but returned no session.");

  return { apiId, apiHash, session };
}
