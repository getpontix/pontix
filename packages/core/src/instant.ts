/**
 * Timestamps from APIs that publish a wall clock and never say which one.
 *
 * This is not a formatting concern, it is a correctness one, and it cost two
 * real defects in one connector:
 *
 * - A match booked for 18:30 arrived as `2026-09-08T16:30:00`. The request
 *   filter asked for matches "from now" using the machine's **local** clock —
 *   16:50 — so a match an hour and a half away was excluded. The account looked
 *   empty.
 * - A token good for one hour arrived as expiring at `15:55:03` while the UTC
 *   clock read `14:55:03`. Read as local time that is an hour in the **past**,
 *   so the lifetime was rejected as non-future and proactive renewal — the
 *   whole point of that connector — silently never happened.
 *
 * Both come from the same mistake: a zone-less timestamp is not local time.
 * When an API is measured to publish UTC, say so explicitly rather than letting
 * `Date` guess from wherever the process happens to be running.
 */

/** Looks like `2026-09-08T16:30:00`, with no zone and no offset. */
const ZONELESS = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/**
 * Now, as the wall clock in UTC, for an API that wants one.
 *
 * `2026-09-08T14:55:03` — no `Z`, because the services this is for reject a
 * timestamp that carries one.
 */
export function naiveUtcNow(at: Date = new Date()): string {
  return at.toISOString().slice(0, 19);
}

/**
 * Marks a zone-less timestamp as the UTC instant it is.
 *
 * Returns the value untouched when it already carries a zone — an API that
 * sometimes sends an offset is telling the truth on those occasions, and
 * overriding it would be the same mistake in the other direction. Anything that
 * is not a timestamp comes back undefined rather than guessed at.
 */
export function asUtcInstant(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;

  if (ZONELESS.test(trimmed)) return `${trimmed.replace(" ", "T")}Z`;
  return Number.isFinite(Date.parse(trimmed)) ? trimmed : undefined;
}

/**
 * A zone-less timestamp as milliseconds since the epoch, read as UTC.
 *
 * The narrow job this exists for: an expiry that would otherwise be read as
 * local and land in the past.
 */
export function epochFromUtc(value: unknown): number | undefined {
  const marked = asUtcInstant(value);
  if (marked === undefined) return undefined;
  const parsed = Date.parse(marked);
  return Number.isFinite(parsed) ? parsed : undefined;
}
