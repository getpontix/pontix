/** The part of an inspected module the summary reads. */
interface InspectedModule {
  readonly id: string;
  readonly version?: string | null;
  readonly install?: string;
  readonly credentials?: readonly { readonly env: string; readonly required: boolean; readonly setBy?: unknown; readonly testOnly?: true }[];
}

/**
 * One line per module for a person: id, version, how it is installed, and the
 * variables it still needs. "Needs" means required, declared by the module and
 * not produced by its own login; it does not say whether they are set, because
 * the credential store is not opened here — `pontix check <module>` answers that.
 */
export function formatSummary(result: {
  readonly modules: readonly InspectedModule[];
  readonly unavailable?: readonly { readonly id: string; readonly problem: string }[];
}): string {
  const lines = result.modules.map((module) => {
    const needs = (module.credentials ?? [])
      .filter((field) => field.required && field.setBy === undefined && field.testOnly !== true)
      .map((field) => field.env);
    return (
      `${module.id} ${module.version ?? "?"} (${module.install ?? "?"})` +
      (needs.length === 0 ? "" : `  needs: ${needs.join(", ")}`)
    );
  });
  for (const entry of result.unavailable ?? []) lines.push(`${entry.id}  UNAVAILABLE: ${entry.problem}`);
  return lines.length === 0 ? "No modules installed." : lines.join("\n");
}
