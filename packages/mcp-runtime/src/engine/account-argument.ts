import { LEGACY_ACCOUNT } from "@pontix/core";
import { z } from "zod";

/**
 * The tool's input with an optional `account` added, or undefined when that is
 * not safe to do.
 *
 * Not safe when the input is not a plain object schema (nothing to extend) or
 * already has an `account` of its own, which belongs to the adapter and must
 * reach it untouched. Such a tool still works; it just always runs against the
 * primary account.
 */
export function withAccount(
  input: z.ZodTypeAny,
  known: readonly string[],
  primary: string,
): z.ZodTypeAny | undefined {
  // Checked by shape rather than `instanceof`, so a schema built with another
  // copy of Zod 4 is still recognised. Zod 4 keeps a schema's kind in
  // `_zod.def.type`; Zod 3's `_def.typeName` no longer exists.
  //
  // A refined object is still of type "object" in Zod 4 (Zod 3 wrapped it in
  // ZodEffects), with the refinement in `checks`. Extending it would hand the
  // refinement a value carrying `account`, so it is left alone, as before.
  const object = input as Partial<z.ZodObject<z.ZodRawShape>> & {
    _zod?: { def?: { type?: string; checks?: readonly unknown[] } };
  };
  const def = object._zod?.def;
  if (def?.type !== "object" || typeof object.extend !== "function") return undefined;
  if (def.checks !== undefined && def.checks.length > 0) return undefined;
  if (object.shape !== undefined && "account" in object.shape) return undefined;

  return object.extend({
    account: z
      .string()
      .optional()
      .describe(
        `Which account to use. Omit it for the primary account (${primary}). Accounts: ${known.join(", ")}.` +
          // The old name of the primary account, so callers written against it still work.
          (known.includes(LEGACY_ACCOUNT) ? "" : ` "${LEGACY_ACCOUNT}" also means the primary account.`),
      ),
  });
}
