import { describe, expect, it } from "vitest";
import { enclosingObject, jsonValueAfterKey, valueEnd } from "./blobs.js";

describe("valueEnd", () => {
  it("finds where an object or an array ends, ignoring braces, brackets and escaped quotes inside strings", () => {
    const text = 'x{"a":"}{]\\"}","b":[1,{"c":2}]}tail';
    expect(text.slice(1, valueEnd(text, 1))).toBe('{"a":"}{]\\"}","b":[1,{"c":2}]}');
    expect(valueEnd("[1,[2],3]x", 0)).toBe(9);
  });

  it("is -1 when the text ends first or the start is not an opening bracket", () => {
    expect(valueEnd('{"a":{"b":1}', 0)).toBe(-1);
    expect(valueEnd('{"a":"unterminated}', 0)).toBe(-1);
    expect(valueEnd("abc", 0)).toBe(-1);
    expect(valueEnd("{}", 5)).toBe(-1);
  });
});

describe("jsonValueAfterKey", () => {
  it("parses the object or array that follows the key", () => {
    expect(jsonValueAfterKey('{"n":3,"items":[{"id":1},{"id":2}],"more":{}}', "items")).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it("skips an occurrence that is not a JSON object or array and reads the next one", () => {
    expect(jsonValueAfterKey('"items":"text" "items":{"id":7}', "items")).toEqual({ id: 7 });
    expect(jsonValueAfterKey('"items":{"id": nope} "items":[1]', "items")).toEqual([1]);
  });

  it("can ask for a kind of value, so an object of the same name does not hide the array inside it", () => {
    const text = '"list":{"filters":[],"list":[{"id":1}],"total":1}';
    expect(jsonValueAfterKey(text, "list")).toEqual({ filters: [], list: [{ id: 1 }], total: 1 });
    expect(jsonValueAfterKey(text, "list", Array.isArray)).toEqual([{ id: 1 }]);
  });

  it("is undefined when the key is missing or never holds JSON", () => {
    expect(jsonValueAfterKey('{"a":1}', "items")).toBeUndefined();
    expect(jsonValueAfterKey('"items":null', "items")).toBeUndefined();
  });
});

describe("enclosingObject", () => {
  it("returns the object that holds the key as one of its own members", () => {
    const text = 'before {"a":{"b":1},"job":{"x":"{","jobDescription":"$77","y":[1]},"z":2} after';
    expect(enclosingObject(text, text.indexOf('"jobDescription"'), "jobDescription")).toEqual({ x: "{", jobDescription: "$77", y: [1] });
  });

  it("is not fooled by a brace inside a string before the object", () => {
    const text = '{"note":"a { b","job":{"id":1,"jobDescription":"$1"}}';
    expect(enclosingObject(text, text.indexOf('"jobDescription"'), "jobDescription")).toEqual({ id: 1, jobDescription: "$1" });
  });

  it("is undefined when no object holds it", () => {
    expect(enclosingObject('"jobDescription":"$1"', 0, "jobDescription")).toBeUndefined();
  });
});
