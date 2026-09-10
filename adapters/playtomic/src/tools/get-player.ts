import { applyMapper, defineTool } from "@conduit/core";
import { z } from "zod";
import { ADAPTER_ID, MAPPERS } from "../mappers.js";
import { player, type Player } from "../shapes.js";
import type { PlaytomicSession } from "../session.js";

export const getPlayerInput = z.object({});

export function toPlayer(payload: unknown): Player {
  return player.parse(applyMapper(MAPPERS, "player", payload, ADAPTER_ID));
}

export const getPlayer = defineTool<PlaytomicSession, typeof getPlayerInput>({
  name: "get_player",
  description:
    "Get the signed-in Playtomic account holder: display name, email and gender. The player's level is published on a different endpoint and is not returned here.",
  descriptions: {
    es: "Obtiene el titular de la cuenta: nombre, correo y género. El nivel del jugador se publica en otro endpoint y no se devuelve aquí.",
  },
  input: getPlayerInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session) {
    return toPlayer(await session.http.requestJson<unknown>("/v2/users/me"));
  },
});
