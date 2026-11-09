import { z } from "zod";

/**
 * Normalised shapes returned to the model.
 *
 * These are ours, not Google's, and deliberately **not** data: they are what
 * the tools promise, so a mapper may change where a value is read from but
 * never what a caller receives. Every mapped result is validated against them,
 * and `parse` drops any key not named here — which is the second wall behind
 * the mapper for everything an event carries that this connector does not
 * return.
 */

/**
 * One event on the operator's own calendar.
 *
 * What is missing is deliberate, and is why `list_events` declares no
 * `thirdPartyData`. `attendees`, `organizer`, `creator` and `conferenceData`
 * are other people's names and addresses, and a tool that returns them has to
 * declare it — which leaves it unregistered unless the operator opts in. That
 * would cost every operator the default experience in exchange for fields
 * nobody asked for. If attendees are ever wanted they are a separate tool that
 * declares what it returns; they do not creep into this shape.
 */
export const event = z.object({
  id: z.string(),
  /** Google omits `summary` for an untitled event, so absent is a real answer. */
  title: z.string().nullable(),
  /**
   * An RFC 3339 instant with its offset for a timed event, a `yyyy-mm-dd` date
   * for an all-day one — exactly as Google sent it. `allDay` says which.
   */
  start: z.string(),
  /** Exclusive for an all-day event: the day *after* its last day. */
  end: z.string().nullable(),
  allDay: z.boolean(),
  location: z.string().nullable(),
  description: z.string().nullable(),
  status: z.string().nullable(),
  /** Where the event opens in Google Calendar. */
  link: z.string().nullable(),
  /**
   * One occurrence of a series. A model must know this before it proposes
   * changing the event, because the change would then mean one date or all of
   * them.
   */
  recurring: z.boolean(),
});

export const eventList = z.object({
  events: z.array(event),
  /** Google has more events in this window than were returned. */
  truncated: z.boolean(),
});

export type GcalEvent = z.infer<typeof event>;
export type GcalEventList = z.infer<typeof eventList>;
