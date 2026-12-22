import { describe, expect, it } from "vitest";
import { DESCRIPTION_HTML, flightOf, jsonRow, LISTING_A, page, pushScripts, searchPage, textChunk } from "./__fixtures__/glassdoor.js";
import { readFlight } from "./flight.js";

describe("readFlight", () => {
  it("joins every pushed string in order, decoding the JSON escapes, across pieces that end inside a row", () => {
    const tricky = { html: '<b>"x"</b>\nline', accent: "Ñandú" };
    const flight = jsonRow("1", tricky) + flightOf();
    const html = page(flight);
    expect(html.match(/__next_f\.push\(\[1,/g)?.length).toBeGreaterThan(5); // the pieces are 211 characters long
    expect(html).toContain("\\u003c"); // and `<` is escaped, as on the live pages
    const read = readFlight(html);
    expect(read.json.startsWith(JSON.stringify(tricky))).toBe(true);
    expect(read.json).toContain('"totalJobsCount":13');
  });

  it("ignores pushes that are not [1, string]", () => {
    const html = `${pushScripts(jsonRow("1", { a: 1 }))}<script>self.__next_f.push([2,"2:{\\"b\\":2}\\n"])</script><script>self.__next_f.push([1])</script>`;
    expect(readFlight(html).json).toBe('{"a":1}');
  });

  it("resolves a text chunk whose length counts UTF-8 bytes, so accents and symbols do not shift what follows", () => {
    const body = "Cocinero/a — año nuevo € ñandú";
    expect(Buffer.byteLength(body)).toBeGreaterThan(body.length);
    const read = readFlight(page(textChunk("2f", body) + jsonRow("30", { after: "ok" })));
    expect(read.chunks.get("2f")).toBe(body);
    expect(read.json).toBe('{"after":"ok"}');
  });

  it("keeps newlines and row-like text inside a chunk as text", () => {
    const body = '<p>uno</p>\n12:T5,hola\n13:{"fake":true}\n';
    const read = readFlight(page(textChunk("40", body) + jsonRow("41", { real: true })));
    expect(read.chunks.get("40")).toBe(body);
    expect(read.chunks.has("12")).toBe(false);
    expect(read.json).toBe('{"real":true}');
  });

  it("keeps chunk text out of the JSON, so a key written in a description is never found as data", () => {
    const read = readFlight(page(textChunk("50", '"jobListings":[{"jobview":{}}]') + jsonRow("51", { ok: 1 })));
    expect(read.json).not.toContain("jobListings");
  });

  it("reads the description chunk of the fixture page", () => {
    expect(readFlight(searchPage()).chunks.get("77")).toBe(DESCRIPTION_HTML);
  });

  it("gives up quietly on a chunk that is longer than the rest and on a page without pushes", () => {
    const truncated = readFlight(page(`${jsonRow("1", { a: 1 })}60:Tffff,short`));
    expect(truncated.json).toBe('{"a":1}');
    expect(truncated.chunks.size).toBe(0);
    expect(readFlight("<html></html>")).toEqual({ json: "", chunks: new Map() });
  });

  it("skips rows without an id and tolerates a bad length", () => {
    const read = readFlight(page(`:HL["/a.css","style"]\n${jsonRow("1", { a: 1 })}61:Tzz,text\n${jsonRow("2", { b: 2 })}`));
    expect(read.json).toContain('{"a":1}');
    expect(read.json).toContain('{"b":2}');
  });

  it("holds the fixture's listing id as data", () => {
    expect(readFlight(searchPage()).json).toContain(`"listingId":${LISTING_A}`);
  });
});
