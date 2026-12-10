import { describe, expect, it } from "vitest";
import { dwrReply } from "./__fixtures__/fares.js";
import { MAX_REPLY_CHARS, parseDwrReply } from "./dwr.js";

const parse = (literal: string) => parseDwrReply(dwrReply("1", literal));

describe("parseDwrReply", () => {
  it("reads scalars, nulls and booleans", () => {
    expect(parse('"hola"')).toBe("hola");
    expect(parse("42")).toBe(42);
    expect(parse("-3.5e2")).toBe(-350);
    expect(parse("true")).toBe(true);
    expect(parse("false")).toBe(false);
    expect(parse("null")).toBeNull();
    expect(parse("undefined")).toBeNull();
  });

  it("reads objects with unquoted keys, quoted keys and nesting", () => {
    expect(parse('{a:1, "b-c":[1,2,{d:null}], e:{}, f:[]}')).toEqual({ a: 1, "b-c": [1, 2, { d: null }], e: {}, f: [] });
  });

  it("decodes the escapes Renfe sends", () => {
    expect(parse(String.raw`"MADRID-CHAMARTÍN \"x\" a\\b \/ \n\t \x41 \'"`)).toBe('MADRID-CHAMARTÍN "x" a\\b / \n\t A \'');
  });

  it("does not let a __proto__ key reach a consumer", () => {
    const value = parse('{"__proto__":{polluted:true},ok:1}') as Record<string, unknown>;
    expect(value).toEqual({ ok: 1 });
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("never runs anything: code in the value is a parse error, not an effect", () => {
    const g = globalThis as Record<string, unknown>;
    for (const literal of ["(g.pwned=1)", "{a:g.pwned=1}", "function(){}", "{a:1+1}", "[1,2,alert(1)]", "{a:1}.b"]) {
      expect(() => parse(literal)).toThrowError(/upstream_changed|not the object literal|unexpected/i);
    }
    expect(g["pwned"]).toBeUndefined();
  });

  it.each([
    ["an unterminated string", '"abc'],
    ["an unterminated object", "{a:1"],
    ["a missing colon", "{a 1}"],
    ["a missing comma", "[1 2]"],
    ["a bad escape", String.raw`"\q"`],
    ["a bad unicode escape", String.raw`"\u12G4"`],
    ["a lone minus", "-"],
    ["an empty value", ""],
  ])("refuses %s", (_name, literal) => {
    expect(() => parse(literal)).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });

  it("refuses nesting deep enough to threaten the stack", () => {
    expect(() => parse("[".repeat(200) + "]".repeat(200))).toThrowError(/nesting too deep/);
  });

  it("refuses more script after the value", () => {
    expect(() => parseDwrReply('r.handleCallback("1","0",{a:1}); stealCookies();')).not.toThrow();
    expect(() => parseDwrReply('r.handleCallback("1","0",{a:1} evil());')).toThrowError(/unexpected content/);
  });

  it("refuses what is not a DWR callback: a page, an exception, an oversized body", () => {
    expect(() => parseDwrReply("<html><body>Queue</body></html>")).toThrowError(/not a DWR callback/);
    expect(() => parseDwrReply('r.handleException("1","0",{message:"x"});')).toThrowError(/error instead of a result/);
    expect(() => parseDwrReply("x".repeat(MAX_REPLY_CHARS + 1))).toThrowError(/far larger/);
  });
});
