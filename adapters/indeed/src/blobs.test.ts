import { describe, expect, it } from "vitest";
import { extractAssignedJson, INITIAL_DATA, JOB_CARDS } from "./blobs.js";
import { CARDS, resultsPage } from "./__fixtures__/indeed.js";

describe("extractAssignedJson", () => {
  it("reads the object assigned after a marker", () => {
    expect(extractAssignedJson('<script>window._initialData={"a":1,"b":{"c":[1,2]}};\n</script>', INITIAL_DATA)).toEqual({ a: 1, b: { c: [1, 2] } });
  });

  it("does not depend on the semicolon, the newline or spaces around the equals sign", () => {
    expect(extractAssignedJson('window._initialData = {"a":1}</script>', INITIAL_DATA)).toEqual({ a: 1 });
    expect(extractAssignedJson('window._initialData={"a":1}', INITIAL_DATA)).toEqual({ a: 1 });
  });

  it("respects braces, quotes and escapes inside strings", () => {
    const value = { title: 'a } b { "quoted" \\ c', list: ["}}", "{{"] };
    expect(extractAssignedJson(`window._initialData=${JSON.stringify(value)};window.other={"x":1};`, INITIAL_DATA)).toEqual(value);
  });

  it("stops at the matching brace, not at the end of the page", () => {
    expect(extractAssignedJson('window._initialData={"a":{"b":1}};var z={"never":true};', INITIAL_DATA)).toEqual({ a: { b: 1 } });
  });

  it("finds the job cards marker with its bracketed key", () => {
    const html = resultsPage();
    const blob = extractAssignedJson(html, JOB_CARDS) as { metaData: { mosaicProviderJobCardsModel: { results: unknown[] } } };
    expect(blob.metaData.mosaicProviderJobCardsModel.results).toHaveLength(CARDS.length);
  });

  it("is undefined when the marker is missing", () => {
    expect(extractAssignedJson("<html></html>", INITIAL_DATA)).toBeUndefined();
  });

  it("is undefined, never a throw, when the value is not an object or the JSON is broken or cut", () => {
    for (const html of ['window._initialData=JSON.parse("{}")', 'window._initialData={"a":', 'window._initialData={"a":1,}', "window._initialData=", 'window._initialData={"a":"unterminated']) {
      expect(extractAssignedJson(html, INITIAL_DATA), html).toBeUndefined();
    }
  });
});
