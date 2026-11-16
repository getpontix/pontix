import { applyMapper, defineTool, z } from "@pontix/core/adapter";
import { ADAPTER_ID, MAPPERS } from "../mappers.js";
import { profile, type Profile } from "../shapes.js";
import type { WallapopSession } from "../session.js";

export const getProfileInput = z.object({});

export function toProfile(payload: unknown): Profile {
  const { registeredAtMs, ...mapped } = applyMapper(MAPPERS, "profile", payload, ADAPTER_ID);
  // Epoch milliseconds in, an ISO instant out: a model cannot tell 1670341523000
  // from a quantity, and an ISO string it can read without arithmetic.
  const registeredAt =
    typeof registeredAtMs === "number" && Number.isFinite(registeredAtMs)
      ? new Date(registeredAtMs).toISOString()
      : null;
  return profile.parse({ ...mapped, registeredAt });
}

export const getProfile = defineTool<WallapopSession, typeof getProfileInput>({
  name: "get_profile",
  description:
    "Get the signed-in Wallapop account holder: id, name, email, phone, public page slug and the instant the account was registered.",
  descriptions: {
    es: "Obtiene el titular de la cuenta de Wallapop: id, nombre, correo, teléfono, el identificador de su página pública y cuándo se registró.",
  },
  input: getProfileInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session) {
    const payload = await session.http.requestJson<unknown>("/api/v3/users/me");
    return toProfile(payload);
  },
});
