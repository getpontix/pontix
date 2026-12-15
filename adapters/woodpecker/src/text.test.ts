import { describe, expect, it } from "vitest";
import { block, clip, instant, oneLine, secondsBetween, stripTerminal } from "./text.js";

describe("stripTerminal", () => {
  it("removes colour codes, cursor movement and other CSI sequences", () => {
    expect(stripTerminal("\u001b[31mred\u001b[0m \u001b[2K\u001b[1Gdone \u001b[38;5;208morange\u001b[m")).toBe("red done orange");
  });

  it("removes OSC sequences, such as a window title or a hyperlink, with either terminator", () => {
    expect(stripTerminal("a\u001b]0;pwned\u0007b")).toBe("ab");
    expect(stripTerminal("a\u001b]8;;https://evil.test\u001b\\link\u001b]8;;\u001b\\b")).toBe("alinkb");
  });

  it("removes escapes with an intermediate byte or a digit final", () => {
    expect(stripTerminal("a\u001b(Bb\u001b7c\u001b8d\u001b)0e\u001b=f\u001bcg")).toBe("abcdefg");
  });

  it("removes control characters but keeps tab", () => {
    expect(stripTerminal("a\u0000b\u0007c\u0008d\te\u007ff\u009bg")).toBe("abcd\tefg");
  });

  it("removes bidirectional overrides, line separators and zero-width characters", () => {
    expect(stripTerminal("pay‮evil‬⁦x⁩ a b c​d﻿e")).toBe("payevilx abcde");
  });

  it("leaves ordinary text, accents and emoji alone", () => {
    expect(stripTerminal("fallo en la compilación ✅ — añadido")).toBe("fallo en la compilación ✅ — añadido");
  });
});

describe("clip", () => {
  it("cuts by characters, not bytes, and says so", () => {
    expect(clip("abcdef", 4)).toBe("abc…");
    expect(clip("ñññññ", 5)).toBe("ñññññ");
    expect(clip("ñññññ", 3)).toBe("ññ…");
  });

  it("does not split a character made of two code units", () => {
    expect(clip("😀😀😀", 2)).toBe("😀…");
  });
});

describe("oneLine and block", () => {
  it("takes the first non-empty line of a commit message", () => {
    expect(oneLine("\n\n  fix: it\n\nlong body", 100)).toBe("fix: it");
  });

  it("returns null for anything that is not text with something in it", () => {
    for (const value of [undefined, null, 4, "", "   \n \u001b[0m"]) expect(oneLine(value, 10)).toBeNull();
    expect(block(undefined, 10)).toBeNull();
    expect(block("  \n ", 10)).toBeNull();
  });

  it("keeps the lines of a block, cleaned, and cuts it", () => {
    expect(block("a\u001b[31m\nb  \r\nc", 100)).toBe("a\nb\nc");
    expect(block("abcdefghij", 5)).toBe("abcd…");
  });
});

describe("instant and secondsBetween", () => {
  it("turns Unix seconds into an ISO instant, and zero into null", () => {
    expect(instant(1797000000)).toBe("2026-12-11T14:40:00.000Z");
    for (const value of [0, -1, undefined, null, "1797000000", Number.NaN, 1e20]) expect(instant(value)).toBeNull();
  });

  it("measures a duration only when it makes sense", () => {
    expect(secondsBetween(10, 70)).toBe(60);
    expect(secondsBetween(10, 10)).toBe(0);
    for (const [a, b] of [[0, 70], [70, 10], [10, 0], [undefined, 5], [5, null]] as const) expect(secondsBetween(a, b)).toBeNull();
  });
});
