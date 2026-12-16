/**
 * The name a client sees. The module prefix keeps two connectors from colliding.
 *
 * Underscore, not a dot: every MCP tool name observed in the wild uses only
 * letters, digits, underscores and dashes, and hosts that re-prefix aggregated
 * tools sanitise anything else. A dot buys nothing and risks being rewritten
 * somewhere downstream, so the separator stays inside the attested charset.
 */
export function qualifiedToolName(adapterId: string, toolName: string): string {
  return `${adapterId}_${toolName}`;
}
