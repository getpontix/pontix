import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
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

  it("escapes a source url rather than trusting it", () => {
    const html = page('https://x.test/" onload="steal()');

    expect(html).not.toContain('onload="steal()');
    expect(html).toContain("&quot;");
  });
});
