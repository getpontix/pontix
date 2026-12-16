import { serverState, type CallEvent } from "../contract.js";
import { ago, esc } from "../format.js";
import { format as fmt, type Strings } from "../i18n.js";
import { stringsFor, type AppState } from "../state.js";

/** The latest calls, kept across restarts, and what drifted during the current run. */
export function activityView(state: AppState): string {
  const t = stringsFor(state);
  const activity = state.activity;

  const state_ = serverState(activity);
  // Drift keeps the red, because it is the one that needs somebody to do
  // something. Otherwise the lamp is about whether pontix is up at all, which
  // is the first thing anybody opening this pane wants to know.
  const lamp = activity.drift.length > 0 ? "bad" : state_ === "serving" ? "live" : "dark";

  const newest = activity.events[0];
  const shown = activity.events.length;
  const head =
    `<div class="bar"><h1>${esc(t.activityTitle)}</h1>` +
    (activity.reported || shown > 0
      ? `<div class="summary"><span class="lamp ${lamp}"></span>` +
        `${esc(state_ === "serving" ? t.serving : t.notServing)}` +
        // The age is a call's, never the status file's: that one moves when the
        // server starts, and "0 calls, 12h ago" read as a call twelve hours old.
        (newest === undefined
          ? ""
          : ` · ${esc(fmt(shown === 1 ? t.callsOne : t.callsMany, { n: shown }))}` +
            ` · ${esc(fmt(t.lastCall, { a: ago(Math.max(0, Date.now() - newest.at), t) }))}`) +
        `</div>`
      : "") +
    `</div><p class="sub">${esc(t.activitySub)}</p>` +
    // Said where it is read, because the obvious next move — a Start button —
    // is one this panel cannot offer: the process belongs to the AI client.
    (state_ === "stopped" ? `<p class="note">${esc(t.notServingWhy)}</p>` : "");

  // Nothing recorded is not zero calls. A server that has never run and a
  // server that ran and did nothing are different things, and reporting the
  // first as the second sends somebody looking for a bug in the second.
  if (!activity.reported && shown === 0) {
    return `${head}<p class="empty">${esc(t.nothingRecorded)}</p>`;
  }

  // Past calls are listed even when no server has reported or it has stopped:
  // they come from the audit, which outlives the run.
  return head + driftPanel(activity.drift, t) + (shown === 0 ? "" : `<p class="caption">${esc(t.everyCall)}</p>`) + calls(activity.events, t, activity.tokenNames);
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

/**
 * "API: home automation" for a call that came in through the REST API: the
 * token's name while it exists, its id once it was revoked. An MCP call has no
 * badge, as before.
 */
export function viaBadge(event: CallEvent, t: Strings, tokenNames: Readonly<Record<string, string>> | undefined): string {
  if (event.via !== "rest") return "";
  const label =
    event.tokenId === undefined ? t.tokens.viaApiNoToken : fmt(t.tokens.viaApi, { a: tokenNames?.[event.tokenId] ?? event.tokenId });
  return `<span class="origin api" data-via="rest">${esc(label)}</span>`;
}

function calls(events: readonly CallEvent[], t: Strings, tokenNames: Readonly<Record<string, string>> | undefined): string {
  if (events.length === 0) return `<p class="empty">${esc(t.noCalls)}</p>`;

  const now = Date.now();
  const rows = events
    .map((event) => {
      const cls = event.outcome === "ok" ? "ok" : event.outcome === "cached" ? "cached" : "bad";
      return (
        `<tr><td class="tool">${esc(event.tool)}${sourceBadge(event, t)}${viaBadge(event, t, tokenNames)}</td>` +
        `<td class="${cls}">${esc(event.outcome)}` +
        `${event.code === undefined ? "" : ` · ${esc(event.code)}`}</td>` +
        `<td class="when" title="${esc(new Date(event.at).toISOString())}">${esc(ago(Math.max(0, now - event.at), t))}</td>` +
        `<td class="num">${esc(event.durationMs)}</td>` +
        // Detail only for a failure: on a call that worked it is noise, and on
        // one that did not it is the only thing anybody came here to read.
        `<td>${esc(event.outcome === "error" ? (event.detail ?? "") : "")}</td></tr>`
      );
    })
    .join("");

  return (
    `<table><thead><tr><th>${esc(t.colTool)}</th><th>${esc(t.colOutcome)}</th>` +
    `<th>${esc(t.colWhen)}</th><th class="num">ms</th><th>${esc(t.colDetail)}</th></tr></thead>` +
    `<tbody>${rows}</tbody></table>`
  );
}
