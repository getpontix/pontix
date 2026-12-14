import { FAVICON_PATH, LOGO } from "./brand.js";
import { STYLES } from "./web/styles.js";

/**
 * The panel's document.
 *
 * The markup, the stylesheet, and one script tag. What the page *does* lives in
 * `src/web/` as TypeScript the compiler reads — it used to live in a template
 * literal here, five hundred lines of it, where a stray brace served a page
 * with no working JavaScript and `tsc` reported nothing at all, because a
 * string is a string. That is the whole reason for this split.
 *
 * @param sourceUrl Where the source of *this* running panel can be obtained.
 *   AGPL-3.0 section 13 requires whoever serves a modified version to offer its
 *   source to the people using it, and only the operator knows where their own
 *   version lives — so this is configuration, not a constant. With none set the
 *   footer names the licence and offers no link, rather than pointing at
 *   somebody else's code and calling it this one.
 */
export function page(sourceUrl?: string): string {
  // Computed here rather than nested inside the template below: a template
  // literal inside a template literal is how a backslash gets eaten on its way
  // to the browser, which is the defect class this file was split up to end.
  const sourceLink =
    sourceUrl === undefined
      ? ""
      : ` · <a id="sourceLink" href="${escapeAttribute(sourceUrl)}" rel="noreferrer">source</a>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pontix</title>
<link rel="icon" href="${FAVICON_PATH}" type="image/svg+xml">
<style>
${STYLES}
</style>
</head>
<body>

<section class="gate" id="gate">
  ${MARK}
  <h1 id="signInTitle">Sign in</h1>
  <p id="signInWhy">This panel decides which connectors run, so it asks first.</p>
  <label for="pass" id="passLabel">Panel passphrase</label>
  <input id="pass" type="password" autocomplete="current-password">
  <button class="primary" id="enter">Unlock</button>
  <p class="hint" id="gateNote">Set with PONTIX_PANEL_PASSPHRASE.</p>
</section>

<div class="shell hidden" id="shell">
  <aside class="rail">
    ${MARK}
    <nav id="nav"></nav>
    <footer>
      <p id="credsNote">Switching a module writes only which ids are enabled.</p>
      <p class="licence">
        <span id="licenceLabel">AGPL-3.0</span>${sourceLink}
      </p>
      <label class="lang"><span id="langLabel">Language</span>
        <select id="lang"></select>
      </label>
      <button class="quiet" id="out">Sign out</button>
    </footer>
  </aside>
  <main id="view"></main>
</div>

<div class="updatebar hidden" id="updateBar"></div>
<div class="modal hidden" id="updateDialog" role="dialog" aria-modal="true" aria-labelledby="pontixUpdateTitle"></div>
<div class="modal hidden" id="mcpDialog" role="dialog" aria-modal="true" aria-labelledby="mcpDialogTitle"></div>
<div class="toast" id="toast"></div>


<script type="module" src="${APP}"></script>
</body>
</html>`;
}

/**
 * The mark and the name, as the sign-in gate and the rail both show them.
 *
 * The name is one element on purpose: the mark is a flex row, and a bare text
 * node beside a span is two flex items, so the gap meant for the logo would
 * split the word in two.
 */
const MARK = `<p class="mark">${LOGO}<span class="name">pon<span>tix</span></span></p>`;

/**
 * Where the browser asks for the panel's code.
 *
 * A file rather than an inline script, which is what lets the Content-Security
 * Policy say `script-src 'self'` instead of `'unsafe-inline'` — the directive
 * that otherwise makes the whole policy decorative.
 */
export const APP_DIR = "/app/";
export const APP = `${APP_DIR}main.js`;

/**
 * Escapes a value being placed inside a double-quoted HTML attribute.
 *
 * The source URL is operator configuration rather than user input, but it is
 * still interpolated straight into markup, and a value that closes the quote
 * early would inject an attribute. Cheap to do correctly, so it is done here
 * rather than assumed elsewhere.
 */
function escapeAttribute(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      default: return "&#39;";
    }
  });
}
