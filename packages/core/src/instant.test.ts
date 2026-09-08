import { describe, expect, it } from "vitest";
import { asUtcInstant, epochFromUtc, naiveUtcNow } from "./instant.js";

/**
 * These functions exist because of two real defects in one connector, and the
 * tests are written to fail if either could come back.
 */
describe("a timestamp an API publishes with no zone", () => {
  it("is marked as the UTC instant it is", () => {
    expect(asUtcInstant("2026-09-08T16:30:00")).toBe("2026-09-08T16:30:00Z");
    expect(asUtcInstant("2026-09-08 16:30:00")).toBe("2026-09-08T16:30:00Z");
    expect(asUtcInstant("2026-09-08T16:30")).toBe("2026-09-08T16:30Z");
    expect(asUtcInstant("2026-09-08T16:30:00.500")).toBe("2026-09-08T16:30:00.500Z");
  });

  it("is left alone when it already carries a zone", () => {
    // An API that sometimes sends an offset is telling the truth on those
    // occasions. Overriding it would be the same mistake in reverse.
    for (const value of ["2026-09-08T16:30:00Z", "2026-09-08T16:30:00+02:00", "2026-09-08T16:30:00-05:00"]) {
      expect(asUtcInstant(value), value).toBe(value);
    }
  });

  it("comes back undefined rather than guessed at", () => {
    for (const value of ["", "   ", "tomorrow", "16:30", 1725806, null, undefined, {}]) {
      expect(asUtcInstant(value), JSON.stringify(value)).toBeUndefined();
    }
  });
});

describe("reading an expiry that would otherwise land in the past", () => {
  it("reads a zone-less expiry as UTC", () => {
    // The defect this prevents: a token good for an hour arrived as expiring
    // at 15:55:03 while the UTC clock read 14:55:03. Read as local that is an
    // hour in the past, the lifetime was rejected as non-future, and proactive
    // renewal silently never happened.
    const inAnHour = new Date(Date.now() + 3_600_000);
    const naive = inAnHour.toISOString().slice(0, 19);

    const parsed = epochFromUtc(naive);

    expect(parsed).toBeDefined();
    expect(Math.round(((parsed as number) - Date.now()) / 60_000)).toBe(60);
  });

  it("does not disagree with an explicitly zoned value", () => {
    const stamp = "2026-09-08T14:55:03Z";

    expect(epochFromUtc(stamp)).toBe(Date.parse(stamp));
  });

  it("refuses anything that is not a timestamp", () => {
    for (const value of ["", "soon", 42, null]) {
      expect(epochFromUtc(value), JSON.stringify(value)).toBeUndefined();
    }
  });
});

describe("asking an API for matches from now", () => {
  it("answers in UTC, with no zone marker the service would reject", () => {
    // The other half of the same defect: asking "from now" with a local clock
    // excluded a match ninety minutes away and made the account look empty.
    const at = new Date("2026-09-08T14:50:29.123Z");

    expect(naiveUtcNow(at)).toBe("2026-09-08T14:50:29");
  });

  it("is never the local wall clock, whatever the process timezone is", () => {
    const at = new Date("2026-09-08T14:50:29Z");
    const local = new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);

    // Only equal where the process runs at UTC; the assertion that matters is
    // that it tracks UTC and not the offset.
    expect(naiveUtcNow(at)).toBe(at.toISOString().slice(0, 19));
    if (at.getTimezoneOffset() !== 0) expect(naiveUtcNow(at)).not.toBe(local);
  });
});
