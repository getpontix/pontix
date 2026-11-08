import { describe, expect, it } from "vitest";
import { readAllowWrites } from "./allow-writes.js";

/**
 * How `--allow-writes` becomes what the runtime is told.
 *
 * The bare flag has a value of `true` and has had since before this flag took
 * names. Everything here is about adding a narrower reading without moving that
 * one, and about refusing the inputs where guessing would mean granting more
 * than the operator typed.
 */
describe("reading --allow-writes", () => {
  it("is off when the flag is absent", () => {
    expect(readAllowWrites([])).toBe(false);
    expect(readAllowWrites(["--allow-third-party-data", "--rpm", "30"])).toBe(false);
  });

  it("keeps the bare flag meaning every write tool", () => {
    expect(readAllowWrites(["--allow-writes"])).toBe(true);
    expect(readAllowWrites(["--rpm", "30", "--allow-writes", "--http"])).toBe(true);
  });

  it("reads a module id", () => {
    expect(readAllowWrites(["--allow-writes=google-calendar"])).toEqual(["google-calendar"]);
  });

  it("reads a qualified tool name", () => {
    expect(readAllowWrites(["--allow-writes=mercadona_add_to_cart"])).toEqual([
      "mercadona_add_to_cart",
    ]);
  });

  it("reads a module id and a qualified tool name in one list", () => {
    expect(readAllowWrites(["--allow-writes=google-calendar,mercadona_add_to_cart"])).toEqual([
      "google-calendar",
      "mercadona_add_to_cart",
    ]);
  });

  it("tolerates spaces around a name and drops repeats", () => {
    expect(readAllowWrites(["--allow-writes=a, b ,a"])).toEqual(["a", "b"]);
  });

  it("joins the names of a repeated flag", () => {
    expect(readAllowWrites(["--allow-writes=a", "--allow-writes=b"])).toEqual(["a", "b"]);
  });

  it("refuses an empty list rather than granting nothing in silence", () => {
    // `--allow-writes=` is someone trying to grant something and failing to
    // say what. Reading it as "nothing" and carrying on is the typo problem
    // this whole flag exists to remove.
    expect(() => readAllowWrites(["--allow-writes="])).toThrow(/--allow-writes=.*at least one/);
    expect(() => readAllowWrites(["--allow-writes=,"])).toThrow(/at least one/);
  });

  it("refuses the bare flag together with names, instead of picking the wider reading", () => {
    // Taking the bare flag would silently widen what the named one was meant
    // to narrow; taking the names would silently narrow what bare asked for.
    expect(() => readAllowWrites(["--allow-writes", "--allow-writes=a"])).toThrow(/either/);
    expect(() => readAllowWrites(["--allow-writes=a", "--allow-writes"])).toThrow(/either/);
  });

  it("does not take a longer flag for this one", () => {
    expect(readAllowWrites(["--allow-writes-everywhere"])).toBe(false);
  });
});
