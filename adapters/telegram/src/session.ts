import { type AdapterContext, type AdapterSession, PontixError } from "@pontix/core/adapter";
import { mapTelegramError } from "./errors.js";
import type { TelegramBackend, TelegramPort } from "./port.js";

/** What every tool in this connector is handed. */
export interface TelegramSession extends AdapterSession {
  /**
   * Runs one upstream operation: waits for the rate limiter, then maps whatever
   * fails into the shared error taxonomy. Tools never touch the port directly.
   */
  call<T>(operation: (port: TelegramPort) => Promise<T>): Promise<T>;
}

/** A positive integer written as digits only; the api id is not a secret, but it is a number. */
export function parseApiId(value: string | undefined): number {
  if (value === undefined || !/^[1-9]\d{0,15}$/.test(value.trim())) {
    throw new PontixError("auth_required", "The Telegram api_id must be a positive whole number. Run `pontix login telegram`.", {
      adapterId: "telegram",
    });
  }
  return Number(value.trim());
}

export async function createTelegramSession(
  context: AdapterContext,
  backend: TelegramBackend,
): Promise<TelegramSession> {
  const apiId = parseApiId(context.credentials["apiId"]);
  const apiHash = context.credentials["apiHash"];
  const session = context.credentials["session"];
  if (apiHash === undefined || apiHash === "" || session === undefined || session === "") {
    throw new PontixError("auth_required", "Telegram credentials are incomplete. Run `pontix login telegram`.", {
      adapterId: "telegram",
    });
  }

  let port: TelegramPort;
  try {
    port = await backend.connect({ apiId, apiHash, session });
  } catch (error) {
    throw mapTelegramError(error);
  }

  const call = async <T>(operation: (port: TelegramPort) => Promise<T>): Promise<T> => {
    await context.limiter.acquire();
    try {
      return await operation(port);
    } catch (error) {
      throw mapTelegramError(error);
    }
  };

  return {
    call,
    async healthcheck(): Promise<void> {
      await call((p) => p.me());
    },
    async close(): Promise<void> {
      // The library can refresh the session while it runs (a datacenter
      // migration, say). Keep the new string, or the next start would begin
      // from one Telegram may have retired. Nothing here may throw, and the
      // string is never logged.
      try {
        const current = await port.exportSession();
        if (current !== "" && current !== session) await context.persistCredential("session", current);
      } catch {
        context.logger.warn("telegram: could not save the refreshed session; the stored one is kept");
      }
      try {
        await port.close();
      } catch {
        context.logger.warn("telegram: the connection did not close cleanly");
      }
    },
  };
}
