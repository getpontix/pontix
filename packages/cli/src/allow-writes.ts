const FLAG = "--allow-writes";

/**
 * What the operator allowed to write: nothing, everything, or exactly what they
 * named.
 *
 * Its own parser because `--allow-writes=a,b` is not the shape of `--rpm <n>`.
 * That one is a flag and a following token, and `readFlag` finds it by looking
 * the flag up and taking the next one. This is one token with the value inside,
 * and `flags.includes("--allow-writes")` does not match it at all — which is how
 * a named grant used to read as no grant.
 *
 * The bare flag stays `true`: every write tool, as it has always been. Two
 * inputs are refused rather than interpreted, both for the same reason —
 * guessing would grant a different amount than the operator typed.
 */
export function readAllowWrites(flags: readonly string[]): boolean | string[] {
  let bare = false;
  const names = new Set<string>();
  let named = false;

  for (const flag of flags) {
    if (flag === FLAG) {
      bare = true;
      continue;
    }
    if (!flag.startsWith(`${FLAG}=`)) continue;

    named = true;
    for (const name of flag.slice(FLAG.length + 1).split(",")) {
      const trimmed = name.trim();
      if (trimmed !== "") names.add(trimmed);
    }
  }

  if (bare && named) {
    throw new Error(
      `${FLAG} takes either no value (every write tool) or a list of names, not both. ` +
        `Pick one: ${FLAG}, or ${FLAG}=<module-or-tool>[,<module-or-tool>].`,
    );
  }
  if (named && names.size === 0) {
    // Not read as "nothing": someone typing this was trying to grant something.
    throw new Error(
      // Both examples are real: a name that matches nothing installed is
      // reported at startup, so an operator who copies one of these gets a
      // working grant rather than that report.
      `${FLAG}= expects at least one module id or qualified tool name, ` +
        `for example ${FLAG}=gcal,gcal_create_event.`,
    );
  }

  if (named) return [...names];
  return bare;
}
