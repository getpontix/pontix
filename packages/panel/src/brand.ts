/**
 * The Pontix mark, drawn once.
 *
 * A bridge between two shapes that do not match: a square, for a service with
 * an API of its own, and a circle, for the standard every assistant speaks.
 * That is the name (pons, pontis: bridge) and the job in one drawing.
 *
 * It is plain SVG on purpose. Inline, it is markup rather than an image fetch,
 * so the page's `img-src 'self'` needs no exception; served as a file, it is the
 * favicon. The README carries a copy as `docs/logo.svg`, and a test holds that
 * copy to this one, so the three cannot drift apart.
 */

/** The drawing, in a 32-unit box, without colours: the caller themes it. */
const SHAPES =
  '<path class="arch" d="M6.5 18Q16 1.5 25.5 18"/>' +
  '<rect class="from" x="2.5" y="18.5" width="8" height="8" rx="1.6"/>' +
  '<circle class="to" cx="25.5" cy="22.5" r="4.2"/>';

/**
 * The mark beside the wordmark. Cropped to the drawing rather than the square
 * box, so it sits on the text's baseline instead of floating above it.
 * Decorative: the word next to it already says the name.
 */
export const LOGO = `<svg class="logo" viewBox="1.5 8.5 29.5 19.5" aria-hidden="true" focusable="false">${SHAPES}</svg>`;

/**
 * The standalone mark, for a browser tab and the README. Its colours are
 * written in, because nothing styles a favicon, and it sits on its own dark
 * tile so it reads on a light tab bar as well as a dark one.
 */
export const FAVICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
  '<rect width="32" height="32" rx="7" fill="#03080f"/>' +
  '<g transform="translate(2.3 .5) scale(.85)" stroke-linecap="round">' +
  SHAPES.replace('class="arch"', 'class="arch" fill="none" stroke="#00dbff" stroke-width="2.8"')
    .replace('class="from"', 'class="from" fill="#eef2f6"')
    .replace('class="to"', 'class="to" fill="#00dbff"') +
  "</g></svg>\n";

/** Where the page asks for the favicon. */
export const FAVICON_PATH = "/favicon.svg";
