import { ConduitError, applyMapper, defineTool } from "@conduit/core";
import { z } from "zod";
import { isRealDate, isRealInstant } from "../instant.js";
import { ADAPTER_ID, MAPPERS } from "../mappers.js";
import { event, type GcalEvent } from "../shapes.js";
import type { GcalSession } from "../session.js";

const DAY_MS = 86_400_000;

/**
 * A flat object with an `allDay` flag, not a union of two shapes: the schema
 * goes to `registerTool` as it is and MCP wants an object at the top, and
 * `list-events.ts` already weighed a top-level `ZodEffects` and left it. The
 * price is that no field can see `allDay` while it is parsed, so the two kinds
 * of value are told apart in `execute`.
 *
 * There is no attendee, guest or conferencing field, and that is the point.
 * Adding an attendee emails another person, and a tool that handles other
 * people's data has to declare `thirdPartyData`, which leaves it unregistered
 * unless the operator opts in. This tool handles only the operator's own.
 */
export const createEventInput = z.object({
  title: z
    .string()
    .min(1)
    // Refused, not trimmed. Whitespace is untitled with extra steps, and it is
    // the same accident the field exists to refuse. Nothing else in this tool
    // rewrites what it was given — the all-day `end` goes out untouched for the
    // same reason — and a value quietly changed on the way through is harder to
    // notice than one that was never accepted.
    .refine((value) => value.trim().length > 0, "A title cannot be only whitespace.")
    .describe(
      "Title of the event. Required, and it cannot be only whitespace: Google allows an untitled event, but one created by accident is worse than a refusal.",
    ),
  start: z
    .string()
    .describe(
      "When the event starts. A timed event takes an ISO-8601 instant WITH a time zone offset, e.g. 2026-11-12T09:00:00+01:00. An all-day event (allDay: true) takes a date, yyyy-mm-dd.",
    ),
  end: z
    .string()
    .describe(
      "When the event ends, in the same form as `start` and strictly after it. For an all-day event it is EXCLUSIVE: the day after the last day, so a two-day event on the 14th and 15th ends on the 16th.",
    ),
  allDay: z
    .boolean()
    .default(false)
    .describe("True for an all-day event, whose `start` and `end` are dates. Defaults to false."),
  description: z.string().optional().describe("Longer text for the event. Omitted when not given."),
  location: z.string().optional().describe("Where the event takes place. Omitted when not given."),
});

type CreateEventInput = z.infer<typeof createEventInput>;

export function toCreatedEvent(payload: unknown): GcalEvent {
  return event.parse(applyMapper(MAPPERS, "event", payload, ADAPTER_ID));
}

function refuse(message: string): never {
  throw new ConduitError("invalid_input", message, { adapterId: ADAPTER_ID });
}

/**
 * Both ends as epoch milliseconds, after checking each is the kind `allDay`
 * promised and that the event is not empty or backwards.
 *
 * Google answers a bad body with a 400 that says nothing a model can act on, so
 * each refusal names the field and what `allDay` was.
 */
function checkWhen(input: CreateEventInput): { start: number; end: number } {
  const [valid, kind, expected] = input.allDay
    ? [isRealDate, "date", "a real yyyy-mm-dd date, e.g. 2026-11-14"]
    : [isRealInstant, "instant", "an ISO-8601 instant with a time zone offset, e.g. 2026-11-12T09:00:00+01:00"];
  for (const field of ["start", "end"] as const) {
    if (!valid(input[field])) {
      refuse(
        `\`${field}\` must be ${expected} because allDay is ${input.allDay}, but it is "${input[field]}"${
          kind === "date" ? "" : " (a date, a missing offset or a day that does not exist are all refused)"
        }.`,
      );
    }
  }

  const start = Date.parse(input.start);
  const end = Date.parse(input.end);
  if (end <= start) {
    // The same-day all-day event is the mistake that lands here, because a
    // model reads `end` as the last day. Saying what the earliest valid end is
    // is what lets it correct itself.
    const hint = input.allDay
      ? ` \`end\` is exclusive, the day after the last day, so an event on ${input.start} alone ends on ${new Date(start + DAY_MS).toISOString().slice(0, 10)}.`
      : "";
    refuse(`\`end\` must be after \`start\`, but they are ${input.start} and ${input.end}.${hint}`);
  }
  return { start, end };
}

export const createEvent = defineTool<GcalSession, typeof createEventInput>({
  name: "create_event",
  description:
    "Create an event on the operator's own primary Google Calendar. " +
    "It does not invite anyone and takes no attendees or guests, so nobody else is emailed. " +
    "A timed event needs `start` and `end` as instants WITH a time zone offset, e.g. 2026-11-12T09:00:00+01:00, and `end` must be after `start`. " +
    "For an all-day event set `allDay: true` and give `start` and `end` as dates (yyyy-mm-dd); `end` is exclusive, the day after its last day, so a two-day all-day event covering the 14th and 15th ends on the 16th, and a one-day event ends the next day. " +
    "`title` is required; `description` and `location` are optional. " +
    "Returns the created event in the same shape `gcal_list_events` returns: id, title, start, end, allDay, location, description, status, link and recurring. " +
    "Attendees and organizers are not returned.",
  descriptions: {
    es: "Crea un evento en tu calendario principal de Google Calendar. No invita a nadie ni admite asistentes, así que no se envía ningún correo a otras personas. Un evento con hora necesita inicio y fin como instantes con su desfase horario, por ejemplo 2026-11-12T09:00:00+01:00, y el fin debe ser posterior al inicio. En un evento de todo el día usa allDay: true y fechas yyyy-mm-dd; la fecha de fin es exclusiva: es el día siguiente al último. Devuelve el evento creado con la misma forma que gcal_list_events.",
  },
  input: createEventInput,
  readOnly: false,
  // No `cacheTtlMs`: it is a write.
  async execute(session, input) {
    const { start, end } = checkWhen(input);

    // A timed instant is re-serialised because RFC 3339 wants seconds and a
    // model writes `09:00`. A date is sent as it came: `toISOString()` would
    // turn it into an instant, and an all-day event would stop being one.
    //
    // The all-day `end` goes out exactly as `list_events` reports it, exclusive
    // and unadjusted. The connector must not read one convention and write
    // another, and the exclusivity is documented-but-unconfirmed (Google's own
    // example implies it, its reference never states it), so arithmetic built
    // on that premise would be worse than passing the value through.
    //
    // No `timeZone`: Google requires it only for a recurring event, which this
    // never creates, and the offset the input already demands carries the zone.
    // No query parameters either: `sendUpdates`, `conferenceDataVersion` and
    // the rest are defaults, and three of them only matter for features this
    // tool deliberately lacks.
    const when = (value: string, instant: number) =>
      input.allDay ? { date: value } : { dateTime: new Date(instant).toISOString() };

    const payload = await session.http.requestJson<unknown>("/calendars/primary/events", {
      method: "POST",
      body: {
        summary: input.title,
        // Left out rather than `null` when absent: `null` would be Google being
        // told to clear a field, not to leave it alone.
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.location === undefined ? {} : { location: input.location }),
        start: when(input.start, start),
        end: when(input.end, end),
      },
    });
    return toCreatedEvent(payload);
  },
});
