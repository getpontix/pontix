import { defineTool, z } from "@pontix/core/adapter";
import type { TelegramSession } from "../session.js";

const input = z.object({});

export const getMe = defineTool<TelegramSession, typeof input>({
  name: "get_me",
  description:
    "Return the Telegram account this connector is signed in as: { id, name, username }. " +
    "Use it to confirm which account is connected. Reads only your own profile.",
  descriptions: {
    es:
      "Devuelve la cuenta de Telegram con la que está iniciada la sesión: { id, name, username }. " +
      "Sirve para confirmar qué cuenta está conectada. Solo lee tu propio perfil.",
  },
  input,
  readOnly: true,
  async execute(session) {
    const me = await session.call((port) => port.me());
    return { id: me.id, name: me.name, username: me.username ?? undefined };
  },
});
