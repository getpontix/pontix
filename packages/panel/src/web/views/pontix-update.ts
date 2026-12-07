import { esc } from "../format.js";
import { stringsFor, type AppState } from "../state.js";

/**
 * The "a new Pontix is out" bar and its what's-new dialog, as markup.
 *
 * Release notes come from GitHub and are somebody else's text. Every character
 * of them goes through `esc`; the only tags written here are the handful this
 * file spells out itself, and a link survives only when its address is under
 * this repository. There is no way for a release body to add an element, an
 * attribute or a script.
 */

const REPOSITORY = "https://github.com/getpontix/pontix/";
const DOCKER_STEPS = "docker compose pull && docker compose up -d";
const SOURCE_STEPS = "git pull && pnpm install && pnpm -r build";

/** The command to copy for how this panel was installed. */
export function updateSteps(install: "docker" | "source"): string {
  return install === "docker" ? DOCKER_STEPS : SOURCE_STEPS;
}

/** An address the page may link to: https, under this repository, and plain. */
export function safeLink(url: string): string | null {
  return url.startsWith(REPOSITORY) && url.length <= 300 && /^[A-Za-z0-9\-._~:/?#@!$&()*+,;=%]+$/.test(url) ? url : null;
}

function link(text: string, url: string): string {
  const safe = safeLink(url);
  return safe === null
    ? esc(text)
    : `<a href="${esc(safe)}" target="_blank" rel="noreferrer noopener">${esc(text)}</a>`;
}

/** One line of text: `**bold**` and `[text](url)` understood, everything else inert. */
function inline(text: string): string {
  const token = /\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let out = "";
  let last = 0;
  for (let match = token.exec(text); match !== null; match = token.exec(text)) {
    out += esc(text.slice(last, match.index));
    out += match[1] !== undefined ? `<strong>${esc(match[1])}</strong>` : link(match[2] ?? "", match[3] ?? "");
    last = match.index + match[0].length;
  }
  return out + esc(text.slice(last));
}

/**
 * A release body as markup: headings, bullet lists, paragraphs, bold and
 * repository links. Anything else, markup included, is shown as the text it is.
 */
export function notesMarkup(notes: string): string {
  const blocks: string[] = [];
  let items: string[] = [];
  const flush = (): void => {
    if (items.length > 0) blocks.push(`<ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>`);
    items = [];
  };
  for (const line of notes.split("\n")) {
    const bullet = /^\s*[*-]\s+(.*)$/.exec(line);
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (bullet !== null) {
      items.push(inline(bullet[1] ?? ""));
      continue;
    }
    flush();
    if (heading !== null) blocks.push(`<h4>${inline(heading[1] ?? "")}</h4>`);
    else if (line.trim() !== "") blocks.push(`<p>${inline(line.trim())}</p>`);
  }
  flush();
  return blocks.join("");
}

/** Whether the bar should show: something newer exists and this version was not dismissed. */
export function updateVisible(state: AppState, dismissed: string | null): boolean {
  const pontix = state.pontix;
  return pontix !== null && pontix.enabled && pontix.state === "available" && pontix.key !== dismissed;
}

export function updateBarMarkup(state: AppState, dismissed: string | null): string {
  if (!updateVisible(state, dismissed)) return "";
  const t = stringsFor(state).pontixUpdate;
  return (
    `<span class="msg">${esc(t.bar)}</span>` +
    `<button class="quiet narrow" data-pontix-open>${esc(t.whatsNew)}</button>` +
    `<button class="quiet narrow" data-pontix-dismiss aria-label="${esc(t.dismiss)}">${esc(t.dismiss)}</button>`
  );
}

export function updateDialogMarkup(state: AppState): string {
  const pontix = state.pontix;
  if (pontix === null || pontix.state !== "available") return "";
  const t = stringsFor(state).pontixUpdate;
  const releases = pontix.releases
    .map((release) => {
      const title = `${esc(release.package)} ${esc(release.version)}`;
      const heading = release.url === null ? title : link(`${release.package} ${release.version}`, release.url);
      const body = release.notes === "" ? `<p class="faint">${esc(t.noNotes)}</p>` : notesMarkup(release.notes);
      return `<section class="release"><h3>${heading}</h3>${body}</section>`;
    })
    .join("");
  const steps = pontix.install === "docker" ? t.stepsDocker : t.stepsSource;
  return (
    `<div class="dialog" role="document">` +
    `<header><h2 id="pontixUpdateTitle">${esc(t.title)}</h2>` +
    `<button class="quiet narrow" data-pontix-close>${esc(t.close)}</button></header>` +
    `<p class="notes-label">${esc(t.notesLabel)}</p><div class="notes">${releases}</div>` +
    `<div class="snip"><div class="snip-bar"><span class="k">${esc(steps)}</span>` +
    `<button class="quiet narrow" data-pontix-copy>${esc(stringsFor(state).connectCopy)}</button></div>` +
    `<pre>${esc(updateSteps(pontix.install))}</pre></div>` +
    (pontix.install === "docker" ? `<p class="faint">${esc(t.pinned)}</p>` : "") +
    `<p class="faint">${esc(t.restart)}</p>` +
    `</div>`
  );
}
