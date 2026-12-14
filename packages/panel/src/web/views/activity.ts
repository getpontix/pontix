import { serverState, type CallEvent } from "../contract.js";
import { ago, esc } from "../format.js";
import { format as fmt, type Strings } from "../i18n.js";
import { stringsFor, type AppState } from "../state.js";

/** What the last `pontix serve` run recorded, and what drifted while it ran. */
export function activityView(state: AppState): string {
  const t = stringsFor(state);
  const activity = state.activity;

  const state_ = serverState(activity);
  // Drift keeps the red, because it is the one that needs somebody to do
  // something. Otherwise the lamp is about whether pontix is up at all, which
  // is the first thing anybody opening this pane wants to know.
  const lamp = activity.drift.length > 0 ? "bad" : state_ === "serving" ? "live" : "dark";

  const head =
    `<div class="bar"><h1>${esc(t.activityTitle)}</h1>` +
    (activity.reported
      ? `<div class="summary"><span class="lamp ${lamp}"></span>` +
        `${esc(state_ === "serving" ? t.serving : t.notServing)} · ` +
        esc(fmt(activity.events.length === 1 ? t.callsOne : t.callsMany, { n: activity.events.length })) +
        (activity.ageMs === undefined ? "" : ` · ${esc(ago(activity.ageMs, t))}`) +
        `</div>`
      : "") +
    `</div><p class="sub">${esc(t.activitySub)}</p>` +
    // Said where it is read, because the obvious next move — a Start button —
    // is one this panel cannot offer: the process belongs to the AI client.
    (state_ === "stopped" ? `<p class="note">${esc(t.notServingWhy)}</p>` : "");

  // Nothing recorded is not zero calls. A server that has never run and a
  // server that ran and did nothing are different things, and reporting the
  // first as the second sends somebody looking for a bug in the second.
  if (!activity.reported) {
    return `${head}<p class="empty">${esc(t.nothingRecorded)}</p>`;
  }

  return head + driftPanel(activity.drift, t) + `<p class="caption">${esc(t.everyCall)}</p>` + calls(activity.events, t);
}

/**
 * Drift on its own, above everything.
 *
 * A mapper that stopped matching its service is the failure this project exists
 * to make visible, not one error among many in a table.
 */
function driftPanel(drifted: readonly CallEvent[], t: Strings): string {
  if (drifted.length === 0) return "";

  const items = drifted
    .slice(0, 6)
    .map((event) => {
      // The server reports in English; only the label around it translates.
      const keys = String(event.detail ?? "").split("Keys received:")[1];
      return (
        `<li><strong>${esc(event.tool)}</strong>` +
        (keys === undefined
          ? ""
          : `<span class="keys">${esc(t.driftKeys)}: ${esc(keys.trim())}</span>`) +
        `</li>`
      );
    })
    .join("");

  return (
    `<div class="drift"><h2>${esc(t.driftTitle)}</h2>` +
    `<p>${esc(t.driftWhy)}</p><ul>${items}</ul></div>`
  );
}

/**
 * Where a call came from: an external MCP server, or a connector. `source` is
 * absent in a report written before MCP servers existed, which means a connector.
 */
export function sourceBadge(event: CallEvent, t: Strings): string {
  const mcp = event.source === "mcp-server";
  return (
    `<span class="origin${mcp ? " mcp" : ""}" data-source="${mcp ? "mcp-server" : "connector"}">` +
    `${esc(mcp ? fmt(t.activitySourceMcp, { a: event.module }) : t.activitySourceConnector)}</span>`
  );
}

function calls(events: readonly CallEvent[], t: Strings): string {
  if (events.length === 0) return `<p class="empty">${esc(t.noCalls)}</p>`;

  const rows = events
    .map((event) => {
      const cls = event.outcome === "ok" ? "ok" : event.outcome === "cached" ? "cached" : "bad";
      return (
        `<tr><td class="tool">${esc(event.tool)}${sourceBadge(event, t)}</td>` +
        `<td class="${cls}">${esc(event.outcome)}` +
        `${event.code === undefined ? "" : ` · ${esc(event.code)}`}</td>` +
        `<td class="num">${esc(event.durationMs)}</td>` +
        // Detail only for a failure: on a call that worked it is noise, and on
        // one that did not it is the only thing anybody came here to read.
        `<td>${esc(event.outcome === "error" ? (event.detail ?? "") : "")}</td></tr>`
      );
    })
    .join("");

  return (
    `<table><thead><tr><th>${esc(t.colTool)}</th><th>${esc(t.colOutcome)}</th>` +
    `<th class="num">ms</th><th>${esc(t.colDetail)}</th></tr></thead>` +
    `<tbody>${rows}</tbody></table>`
  );
}
