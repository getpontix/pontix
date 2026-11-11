import { ConduitError, defineTool } from "@conduit/core";
import { z } from "zod";
import { ADAPTER_ID } from "../mappers.js";
import { deletedEvent, type GcalDeletedEvent } from "../shapes.js";
import type { GcalSession } from "../session.js";

/**
 * The first tool in this repository that destroys something, and its caller is
 * a model. `title` is there for that reason: an id alone is a thing a model can
 * misremember or copy from the wrong row, and a delete with a wrong id removes
 * an event that mattered. Asking for the title as well makes the model say what
 * it believes it is deleting, and the tool checks that against the event before
 * anything is sent.
 */
export const deleteEventInput = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .describe(
      "The id of the event to delete, as `gcal_list_events` or `gcal_create_event` returned it. Required. It identifies one event on the primary calendar.",
    ),
  title: z
    .string()
    .min(1)
    // Refused, not trimmed, for the reason `create_event` gives: a value changed
    // on the way through is harder to notice than one never accepted. It is also
    // compared exactly, so trimming it here would loosen the check it exists for.
    .refine((value) => value.trim().length > 0, "A title cannot be only whitespace.")
    .describe(
      "A safety confirmation, not a new title. It must match the event's CURRENT title exactly, character for character. If it does not, nothing is deleted and the refusal names both titles. Take it from the event as it was listed, never from memory.",
    ),
});

type DeleteEventInput = z.infer<typeof deleteEventInput>;

function refuse(message: string): never {
  throw new ConduitError("invalid_input", message, { adapterId: ADAPTER_ID });
}

/**
 * Reads only the two fields the guard needs, straight off the payload and not
 * through the `event` mapper.
 *
 * The mapper exists to build a result and is allowed to throw `upstream_changed`
 * on an event it does not expect. Here that would turn a safety read into a
 * failure, and a tombstone is exactly where it could happen: a cancelled
 * occurrence of a recurring event can come back without a `start`. Reading raw
 * keeps "already deleted" answerable.
 *
 * It cannot fail open. A payload that is not an object stops the call, a
 * `status` that is not exactly `"cancelled"` is treated as a live event, and a
 * `summary` that is absent or not a string never equals a title the schema
 * guarantees is non-empty, so every surprise lands on a refusal and none on a
 * delete.
 */
function readGuardFields(payload: unknown, id: string): { status: unknown; summary: unknown } {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new ConduitError(
      "upstream_changed",
      `Google's answer for event ${id} was not an event, so its title could not be checked. Nothing was deleted.`,
      { adapterId: ADAPTER_ID },
    );
  }
  const fields = payload as Record<string, unknown>;
  return { status: fields["status"], summary: fields["summary"] };
}

/**
 * Both requests carry the id in the path, so it is encoded here: `#buildUrl` in
 * core strips a leading slash and hands the rest to `new URL`, which would let
 * `..` climb out of the events collection and `?` start a query.
 */
const eventPath = (id: string): string => `/calendars/primary/events/${encodeURIComponent(id)}`;

export const deleteEvent = defineTool<GcalSession, typeof deleteEventInput>({
  name: "delete_event",
  description:
    "Delete an event from the operator's own primary Google Calendar. This removes an event, so it is guarded. " +
    "Both `id` and `title` are required. `title` is a safety confirmation and must match the event's current title exactly; " +
    "the event is read first, and if the titles differ nothing is deleted and the refusal names both. " +
    "If no event has that id, nothing is deleted. If the event was already deleted, that is reported as `already_deleted` and nothing is sent. " +
    "Returns `id`, `title` and `outcome`, which is `deleted` when this call removed the event and `already_deleted` when it was already gone. " +
    "If the call fails with `outcome_unknown`, the request was sent once and not repeated: check whether the event still appears in `gcal_list_events` before trying again.",
  descriptions: {
    es: "Elimina un evento de tu calendario principal de Google Calendar. Como borra algo, está protegido. Hacen falta `id` y `title`. `title` es una confirmación de seguridad y debe coincidir exactamente con el título actual del evento: primero se lee el evento y, si los títulos difieren, no se elimina nada y el rechazo nombra ambos. Si ningún evento tiene ese id, no se elimina nada. Si el evento ya estaba eliminado, se informa como `already_deleted` y no se envía nada. Devuelve `id`, `title` y `outcome`: `deleted` si esta llamada lo eliminó y `already_deleted` si ya no existía.",
  },
  input: deleteEventInput,
  readOnly: false,
  // No `cacheTtlMs`: it is a write.
  // No `thirdPartyData`: it returns the id and title of the operator's own
  // event and nothing about anyone else.
  async execute(session, input: DeleteEventInput): Promise<GcalDeletedEvent> {
    const path = eventPath(input.id);

    // A deleted Google event is not destroyed. It stays readable by id with
    // `status: "cancelled"`, which is what lets "already deleted" and "no such
    // event" be told apart without guessing.
    let payload: unknown;
    try {
      payload = await session.http.requestJson<unknown>(path);
    } catch (error) {
      if (error instanceof ConduitError && error.code === "upstream_unavailable" && error.upstreamStatus === 404) {
        refuse(`No event has the id "${input.id}" on the primary calendar, so nothing was deleted.`);
      }
      throw error;
    }

    const { status, summary } = readGuardFields(payload, input.id);
    const current = typeof summary === "string" ? summary : null;

    // The title is checked before anything is reported about the event, and the
    // order is the whole point of the guard. Answering "already deleted" first
    // would mean a mistyped id that happens to land on some other cancelled
    // event comes back as a success: the caller is told their event is gone
    // while it is still sitting on the calendar. Nothing would be destroyed,
    // but a false report is the failure this connector spends the most effort
    // avoiding, and a delete that silently did not happen is exactly that.
    //
    // The cost is the opposite case: an event that really was deleted and kept
    // no title cannot be confirmed, so it is refused rather than reported. That
    // is the safe direction, and the refusal says which case it is instead of
    // leaving the caller to guess. A real tombstone keeps its `summary` — it
    // was measured on 2026-11-11 — so this is the rarer of the two.
    if (current !== input.title) {
      const describeEvent =
        current !== null
          ? `is titled "${current}"`
          : status === "cancelled"
            ? "has already been deleted and kept no title to confirm against"
            : "is untitled";
      refuse(
        `The title does not match, so nothing was deleted. You gave "${input.title}" but the event with id "${input.id}" ${describeEvent}. Confirm which event is meant and send its current title.`,
      );
    }

    // Confirmed to be the event the caller named, and already gone. The caller
    // wanted it gone and it is, so nothing is sent.
    if (status === "cancelled") {
      return deletedEvent.parse({ id: input.id, title: current, outcome: "already_deleted" });
    }

    // The raw `request`, not `requestJson`: a 204 has an empty body, and
    // `requestJson` would read it as `upstream_changed`. The body is ignored.
    await session.http.request(path, { method: "DELETE" });
    return deletedEvent.parse({ id: input.id, title: current, outcome: "deleted" });
  },
});
