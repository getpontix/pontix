import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FAVICON, FAVICON_PATH } from "./brand.js";
import { APP, page } from "./page.js";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * The one contract between the document and the code that runs in it.
 *
 * The markup lives here and the code that reaches into it lives in `web/`, and
 * nothing in the type system connects an `id` attribute to a lookup for it. So
 * it is checked by reading both: a lookup for an element the page does not have
 * is a page that throws on load, which is the failure mode this whole split was
 * done to end, and it would be a shame to reintroduce it one directory over.
 */
function idsIn(html: string): Set<string> {
  return new Set([...html.matchAll(/\bid="([a-zA-Z][\w-]*)"/g)].map((match) => match[1] as string));
}

/**
 * The ids the browser code looks up, split by whether it insists on them.
 *
 * `el` and `say` throw when the element is absent, so those have to be in every
 * page. A bare `getElementById` is the deliberate maybe — used for the source
 * link, which exists only when the operator configured one — so those are
 * checked against the page that has it.
 */
function idsAskedFor(): { required: { id: string; where: string }[]; optional: string[] } {
  const required: { id: string; where: string }[] = [];
  const optional: string[] = [];
  for (const file of ["web/dom.ts", "web/main.ts"]) {
    const source = readFileSync(join(HERE, file), "utf8");
    for (const [, id] of source.matchAll(/\b(?:el|say)\("([a-zA-Z][\w-]*)"\)/g)) {
      required.push({ id: id as string, where: file });
    }
    for (const [, id] of source.matchAll(/getElementById\("([a-zA-Z][\w-]*)"\)/g)) {
      optional.push(id as string);
    }
  }
  return { required, optional };
}

describe("the document and the code that runs in it", () => {
  it("has an element for every element the page's code reaches for", () => {
    const present = idsIn(page());
    const { required, optional } = idsAskedFor();

    // If this ever finds nothing, the patterns above stopped matching and the
    // test is asserting emptiness rather than agreement.
    expect(required.length).toBeGreaterThan(8);
    for (const { id, where } of required) {
      expect(present.has(id), `${where} reaches for #${id}, which the page does not have`).toBe(true);
    }

    // The optional ones still have to be real somewhere, or the check is
    // silently skipping a lookup that can never find anything.
    const configured = idsIn(page("https://example.test/conduit"));
    expect(optional.length).toBeGreaterThan(0);
    for (const id of optional) {
      expect(configured.has(id), `#${id} is looked up and no page ever has it`).toBe(true);
    }
  });

  it("loads its code from one module, from this origin", () => {
    const html = page();

    expect(html).toContain(`<script type="module" src="${APP}">`);
    // One script tag and no inline code: that is what lets the policy say
    // `script-src 'self'`, which is the difference between a policy and a
    // decoration.
    expect(html.match(/<script/g) ?? []).toHaveLength(1);
    expect(html).not.toMatch(/<script>[\s\S]*\S/);
  });

  it("closes every tag it opens", () => {
    const html = page();

    for (const tag of ["html", "head", "body", "style", "script", "section", "aside", "footer", "main"]) {
      const open = (html.match(new RegExp(`<${tag}[\\s>]`, "g")) ?? []).length;
      const close = (html.match(new RegExp(`</${tag}>`, "g")) ?? []).length;
      expect(close, `<${tag}>`).toBe(open);
    }
  });

  it("offers the source when the operator names one, and never somebody else's", () => {
    expect(page()).not.toContain("sourceLink");
    expect(page("https://example.test/conduit")).toContain('href="https://example.test/conduit"');
  });

  it("carries the product's name, not the one it had before", () => {
    const html = page();

    // The rename moved every identifier and missed the wordmark, because it is
    // split across a span and no search for the whole word could find it.
    // Matching the visible text with the markup removed is what catches that.
    const visible = html.replace(/<[^>]+>/g, "").toLowerCase();
    expect(visible).not.toContain("conduit");
    // The sign-in gate, the first-run guide and the rail each carry the mark.
    expect(html.match(/class="mark"/g) ?? []).toHaveLength(3);
    expect(visible.match(/pontix/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    // The mark is a flex row, and a word split across two of its children is
    // drawn with the row's gap in the middle of it: "PON  TIX".
    expect(html.match(/<span class="name">pon<span>tix<\/span><\/span>/g) ?? []).toHaveLength(3);
  });

  it("draws its mark inline, so the image policy has nothing to allow", () => {
    const html = page();

    // `img-src 'self'` blocks a data: URI, and inline SVG is markup, not an
    // image fetch, so the mark needs no change to the policy.
    expect(html).not.toMatch(/src="data:/);
    const logos = html.match(/<svg class="logo"[^>]*>/g) ?? [];
    expect(logos).toHaveLength(3);
    // Each one, not merely somewhere on the page: the word beside it already
    // says the name, and a screen reader should not announce a drawing too.
    for (const logo of logos) {
      expect(logo).toContain('aria-hidden="true"');
    }
  });

  it("names its tab icon on this origin", () => {
    expect(page()).toContain(`<link rel="icon" href="${FAVICON_PATH}" type="image/svg+xml">`);
  });

  it("ships the same mark in the README as in the panel", () => {
    // docs/logo.svg is a copy, because a README cannot import a module. A copy
    // nobody checks is a copy that drifts, so this one is checked.
    const copy = readFileSync(join(HERE, "..", "..", "..", "docs", "logo.svg"), "utf8");
    expect(copy).toBe(FAVICON);
  });

  it("keeps the landing's two languages pointing at each other", () => {
    const site = join(HERE, "..", "..", "..", "site");
    const en = readFileSync(join(site, "index.html"), "utf8");
    const es = readFileSync(join(site, "es", "index.html"), "utf8");

    // Search engines ignore relative hreflang URLs, and an alternate set only
    // counts when both pages declare the same one.
    const alternates = (html: string) => html.match(/<link rel="alternate"[^>]*>/g) ?? [];
    expect(alternates(en)).toHaveLength(3);
    expect(alternates(es)).toEqual(alternates(en));
    for (const link of alternates(en)) {
      expect(link).toMatch(/href="https:\/\/pontix\.dev\//);
    }

    // The switcher names files, not directories: a directory link opens a
    // listing when the page is read from disk, which is how it is previewed.
    expect(en).toContain('href="es/index.html"');
    expect(es).toContain('href="../index.html"');
    // One level down, so the shared assets are one level up.
    expect(es).toContain('href="../styles.css"');
    expect(es).toContain('href="../logo.svg"');
  });

  it("ships the same mark on the landing page", () => {
    // site/ is deployed on its own, so it carries its own copy rather than
    // reaching into docs/. Same reasoning as the README copy above.
    const copy = readFileSync(join(HERE, "..", "..", "..", "site", "logo.svg"), "utf8");
    expect(copy).toBe(FAVICON);
  });

  it("escapes a source url rather than trusting it", () => {
    const html = page('https://x.test/" onload="steal()');

    expect(html).not.toContain('onload="steal()');
    expect(html).toContain("&quot;");
  });
});
