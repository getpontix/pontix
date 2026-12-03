import type { LoginIO } from "@pontix/core/adapter";
import type { TelegramBackend } from "./port.js";

export const TERMS_URL = "https://core.telegram.org/api/terms";
export const CREDENTIALS_URL = "https://my.telegram.org";

/**
 * What the login says, by language.
 *
 * The same shape as a tool's `descriptions`: a code per language, English as
 * the fallback for any other. The two short quotations in each notice are from
 * the API Terms of Service as fetched on 2026-11-24 (section 1.5 and section
 * 4.2) and stay in English in every language, inside quotes: they are what
 * Telegram wrote, and a translation of them would not be a quotation. Spanish
 * is neutral (tú, no voseo).
 */
interface Messages {
  readonly notice: string;
  readonly accept: string;
  readonly refused: string;
  readonly needCredentials: string;
  readonly askApiId: string;
  readonly badApiId: string;
  readonly askApiHash: string;
  readonly emptyApiHash: string;
  readonly scan: string;
  readonly password: string;
  readonly badPassword: string;
  readonly noSession: string;
}

const EN: Messages = {
  notice: [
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
  ].join("\n"),
  accept: "Do you accept this and want to continue? (y/N)",
  refused: "Not accepted. Nothing was contacted and nothing was stored.",
  needCredentials: `You need your own api_id and api_hash. Get them at ${CREDENTIALS_URL}: sign in, open "API development tools" and create an app.`,
  askApiId: "api_id (a number):",
  badApiId: "The api_id must be a positive whole number.",
  askApiHash: "api_hash:",
  emptyApiHash: "The api_hash cannot be empty.",
  scan: "In Telegram on your phone: Settings > Devices > Link Desktop Device, then scan the code below. It refreshes every few seconds.",
  password: "Two-step verification password:",
  badPassword: "That password was not accepted. Try again.",
  noSession: "Telegram signed in but returned no session.",
};

const ES: Messages = {
  notice: [
    "Antes de conectar Telegram, lee esto.",
    "",
    "- Este conector es solo para uso personal de tu propia cuenta.",
    `- Las Condiciones del servicio de la API de Telegram (${TERMS_URL}) limitan cómo pueden usarse los datos de su plataforma. ` +
      'La sección 1.5 se refiere a "the development, enhancement or deployment of artificial intelligence", ' +
      "y entregar tus chats a un servicio de IA podría estar comprendido en ella.",
    '- Si Telegram detecta una infracción, la sección 4.2 dice que puede "discontinue your access to Telegram API": ' +
      "tu api_id puede ser revocado y la cuenta, limitada.",
    "- Los mensajes de tus chats también son datos de otras personas. Leérselos a un servicio de IA es decisión y responsabilidad tuya.",
    "- El conector es de solo lectura: nunca envía, edita, elimina ni marca nada como leído.",
    "- La sesión que guarda equivale a acceso completo a tu cuenta. Mantenla en secreto.",
    "- Sin garantía. Lo usas bajo tu propio riesgo.",
  ].join("\n"),
  accept: "¿Aceptas esto y quieres continuar?",
  refused: "No aceptado. No se contactó con Telegram ni se guardó nada.",
  needCredentials: `Necesitas tu propio api_id y api_hash. Obtenlos en ${CREDENTIALS_URL}: inicia sesión, abre "API development tools" y crea una app.`,
  askApiId: "api_id (un número):",
  badApiId: "El api_id debe ser un número entero positivo.",
  askApiHash: "api_hash:",
  emptyApiHash: "El api_hash no puede estar vacío.",
  scan: "En Telegram, en tu teléfono: Ajustes > Dispositivos > Vincular dispositivo de escritorio, y escanea el código de abajo. Se renueva cada pocos segundos.",
  password: "Contraseña de verificación en dos pasos:",
  badPassword: "Esa contraseña no fue aceptada. Inténtalo de nuevo.",
  noSession: "Telegram inició sesión pero no devolvió ninguna sesión.",
};

const BY_LOCALE: Readonly<Record<string, Messages>> = { en: EN, es: ES };

/**
 * The messages for a locale (`es`, `es-mx`): its language's, else English.
 *
 * Takes `unknown` because an adapter newer than the CLI running it gets an io
 * with no `locale` at all, and that must read as English, not crash. A table
 * lookup by own key only, so `constructor` and the like fall back too.
 */
export function messagesFor(locale: unknown): Messages {
  if (typeof locale !== "string") return EN;
  const language = locale.toLowerCase().split(/[-_]/)[0] as string;
  return Object.hasOwn(BY_LOCALE, language) ? (BY_LOCALE[language] as Messages) : EN;
}

/** Shown before anything touches Telegram. */
export const RISK_NOTICE = EN.notice;
export const REFUSED = EN.refused;

/**
 * `pontix login telegram`: notice, then api credentials, then QR sign-in.
 *
 * Returns only the fields to keep; the CLI stores them. A secret is read with
 * `secret: true` and is never printed. Everything said is in `io.locale`.
 */
export async function runTelegramLogin(
  io: LoginIO,
  current: Readonly<Record<string, string | undefined>>,
  backend: TelegramBackend,
): Promise<Readonly<Record<string, string>>> {
  const m = messagesFor(io.locale);
  io.say(m.notice);
  if (!(await io.confirm(m.accept))) {
    throw new Error(m.refused);
  }

  let apiId = current["apiId"];
  let apiHash = current["apiHash"];
  const missing = apiId === undefined || apiId === "" || apiHash === undefined || apiHash === "";
  if (missing) io.say(m.needCredentials);
  if (apiId === undefined || apiId === "") {
    apiId = (await io.ask(m.askApiId)).trim();
  }
  if (!/^[1-9]\d{0,15}$/.test(apiId)) {
    throw new Error(m.badApiId);
  }
  if (apiHash === undefined || apiHash === "") {
    apiHash = (await io.ask(m.askApiHash, { secret: true })).trim();
  }
  if (apiHash === "") throw new Error(m.emptyApiHash);

  io.say(m.scan);
  const session = await backend.loginByQr({
    apiId: Number(apiId),
    apiHash,
    onUrl: (url) => io.showQr(url),
    password: () => io.ask(m.password, { secret: true }),
    onInvalidPassword: () => io.say(m.badPassword),
    signal: io.signal,
  });
  if (session === "") throw new Error(m.noSession);

  return { apiId, apiHash, session };
}
