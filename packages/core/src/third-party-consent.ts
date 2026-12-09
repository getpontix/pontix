/**
 * Module id, then the adapter's own tool name, then the kinds of other people's
 * data the operator agreed to. The tool key is the bare name (`search_offers`),
 * not the qualified one a model sees (`infojobs_search_offers`).
 *
 * The control panel writes this into `panel.json` and `pontix serve` reads it,
 * so both sides share this one type and this one parser rather than each
 * keeping a copy that can drift.
 */
export type ThirdPartyConsent = Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;

/** Module ids are package-name segments; nothing else is allowed near a shell. */
export const MODULE_ID = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * The consent a `panel.json` value holds, keeping only what is well formed.
 *
 * Defensive in one direction: a malformed entry is dropped, never read as
 * consent. A module id that is not a plain id is dropped (the file is writable
 * by whoever holds the volume, and the id ends up on a command line further
 * down), and a tool whose list holds anything but strings is left out whole
 * rather than trimmed, because a half-understood list is not what the operator
 * agreed to.
 */
export function parseThirdPartyConsent(value: unknown): ThirdPartyConsent {
  if (!isRecord(value)) return {};
  const consent: Record<string, Record<string, readonly string[]>> = {};
  for (const [moduleId, tools] of Object.entries(value)) {
    if (!MODULE_ID.test(moduleId) || !isRecord(tools)) continue;
    const kept: Record<string, readonly string[]> = {};
    for (const [tool, kinds] of Object.entries(tools)) {
      if (Array.isArray(kinds) && kinds.every((kind) => typeof kind === "string")) kept[tool] = kinds as string[];
    }
    if (Object.keys(kept).length > 0) consent[moduleId] = kept;
  }
  return consent;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
