import type { StoredFileEntry } from "@pontix/core";
import { bytes, esc, stamp } from "../format.js";
import { format as fmt } from "../i18n.js";
import { stringsFor, type AppState } from "../state.js";

/**
 * The file area: where the files live, what is in them, a way to give a
 * connector a file, and a way to delete one.
 *
 * Rendered to a string like every other pane, so what it says (and what it
 * refuses to say) can be read back in a test without a DOM.
 */

/** One place a file can be uploaded to: a connector, and an account of it when it is not the primary. */
export interface UploadTarget {
  /** The area name the server knows it by: `<module>` or `<module>@<account>`. */
  readonly area: string;
  readonly label: string;
}

/**
 * Every area the page may upload into: each connector, and each of its
 * accounts. The primary account's area is the connector's id alone, which is
 * how the server names it, so the label only adds the account when there is a
 * second one to tell apart.
 */
export function uploadTargets(state: AppState): UploadTarget[] {
  return state.modules.flatMap((module) =>
    module.accounts.map((account) => ({
      area: account.primary ? module.id : `${module.id}@${account.name}`,
      label: account.primary && module.accounts.length === 1 ? module.displayName : `${module.displayName} · ${account.name}`,
    })),
  );
}

/** What to call an area: its connector's name when that is installed, else the area as it is on disk. */
export function areaLabel(state: AppState, area: string): string {
  return uploadTargets(state).find((target) => target.area === area)?.label ?? area;
}

function form(state: AppState): string {
  const t = stringsFor(state);
  const targets = uploadTargets(state);
  const head = `<h2>${esc(t.filesUploadTitle)}</h2><p class="hint">${esc(t.filesUploadWhy)}</p>`;
  if (targets.length === 0) return `<div class="files-upload">${head}<p class="note">${esc(t.filesUploadNone)}</p></div>`;

  // An area chosen earlier that is no longer offered (its account was removed) falls back to the first.
  const chosen = targets.some((target) => target.area === state.filesArea) ? state.filesArea : (targets[0] as UploadTarget).area;
  const options = targets
    .map((target) => `<option value="${esc(target.area)}"${target.area === chosen ? " selected" : ""}>${esc(target.label)}</option>`)
    .join("");
  const busy = state.filesUploading;
  return (
    `<div class="files-upload">${head}` +
    `<div class="kv"><label class="k" for="files-area">${esc(t.filesUploadConnector)}</label>` +
    `<select id="files-area" data-upload-area>${options}</select></div>` +
    `<div class="kv"><label class="k" for="files-file">${esc(t.filesUploadFile)}</label>` +
    `<input id="files-file" type="file" data-upload-file${busy ? " disabled" : ""}>` +
    `<button class="quiet narrow" data-upload${busy ? " disabled" : ""}>${esc(busy ? t.filesUploading : t.filesUploadButton)}</button></div>` +
    `</div>`
  );
}

function row(state: AppState, file: StoredFileEntry): string {
  const t = stringsFor(state);
  const upload = file.kind === "upload";
  const href = `/files/${file.area}/${upload ? "uploads/" : ""}${file.ref}`;
  const incomplete = file.incomplete === true;
  return (
    `<tr><td class="tool">${esc(incomplete ? t.filesIncomplete : file.name)}` +
    `<span class="origin">${esc(upload ? t.filesFromYou : t.filesFromConnector)}</span></td>` +
    `<td class="num">${esc(bytes(file.size))}</td>` +
    `<td>${esc(stamp(file.createdAt))}</td>` +
    `<td>${esc(file.expiresAt === null ? t.filesNever : stamp(file.expiresAt))}</td>` +
    `<td class="acts">${incomplete ? "" : `<a class="quiet narrow" href="${esc(href)}" download>${esc(t.filesDownload)}</a>`}` +
    `<button class="quiet narrow" data-file-delete data-file-area="${esc(file.area)}" data-file-kind="${esc(file.kind)}" ` +
    `data-file-ref="${esc(file.ref)}" data-file-name="${esc(file.name)}">${esc(t.filesDelete)}</button></td></tr>`
  );
}

/** The file list, one table per area so each connector's files read together. */
function listing(state: AppState, files: readonly StoredFileEntry[]): string {
  const t = stringsFor(state);
  if (files.length === 0) return `<p class="empty">${esc(t.filesEmpty)}</p>`;
  const areas = [...new Set(files.map((file) => file.area))];
  return areas
    .map(
      (area) =>
        `<h2>${esc(areaLabel(state, area))}</h2>` +
        `<table><thead><tr><th>${esc(t.filesColName)}</th><th class="num">${esc(t.filesColSize)}</th>` +
        `<th>${esc(t.filesColCreated)}</th><th>${esc(t.filesColExpires)}</th><th></th></tr></thead><tbody>` +
        files
          .filter((file) => file.area === area)
          .map((file) => row(state, file))
          .join("") +
        `</tbody></table>`,
    )
    .join("");
}

export function filesView(state: AppState): string {
  const t = stringsFor(state);
  const head = `<div class="bar"><h1>${esc(t.filesTitle)}</h1></div><p class="sub">${esc(t.filesSub)}</p>`;
  const answer = state.files;
  if (answer === null) return `${head}<p class="empty">${esc(state.filesFailed ? t.filesLoadFailed : t.filesLoading)}</p>`;

  const where =
    `<div class="kv"><span class="k">${esc(t.filesFolder)}</span><code>${esc(answer.dir)}</code></div>` +
    `<p class="hint">${esc(t.filesFolderWhy)}</p>`;
  const usage =
    `<p class="hint">${esc(fmt(t.filesUsage, { used: bytes(answer.usedBytes), total: bytes(answer.maxTotalBytes) }))} ` +
    `${esc(fmt(t.filesLimits, { max: bytes(answer.maxBytes), days: Math.round(answer.ttlMs / (24 * 60 * 60 * 1000)) }))}</p>`;
  return head + `<div class="connect">${where}${usage}</div>` + form(state) + listing(state, answer.files);
}
