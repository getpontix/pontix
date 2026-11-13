import { describe, expect, it } from "vitest";
import { z as zod } from "zod";
import { z } from "./index.js";

/**
 * What these pin is that core's re-export is the real zod and not a second
 * copy of it. An adapter builds its schemas with `z` from core and the runtime
 * validates them with zod's own classes; if those are two different modules,
 * every schema an adapter declares stops being recognised.
 */
describe("the zod core re-exports", () => {
  it("is the same object the dependency exports, not a copy", () => {
    expect(z).toBe(zod);
  });

  it("builds schemas the dependency's own classes recognise", () => {
    // The failure this guards against is silent: with two copies both of these
    // are `ZodString` by name and neither is an instance of the other.
    expect(z.string()).toBeInstanceOf(zod.ZodString);
    expect(z.object({ id: z.string() })).toBeInstanceOf(zod.ZodObject);
  });

  it("parses through core's export exactly as it would through the dependency", () => {
    const schema = z.object({ id: z.string().min(1) });

    expect(schema.parse({ id: "evt-1" })).toEqual({ id: "evt-1" });
    expect(schema.safeParse({ id: "" }).success).toBe(false);
  });
});
