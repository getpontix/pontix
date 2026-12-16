import { z } from "zod";

/**
 * A tool's input as JSON Schema, for a caller that is not MCP.
 *
 * `io: "input"` is what a caller has to send, so a field a transform produces is
 * not asked for. A schema part JSON cannot say (a function, a Date, a transform's
 * output) becomes "anything" instead of throwing: one odd tool must not take the
 * whole list down, and a loose schema is still correct, only less helpful.
 */
export function inputJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  return z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
}
