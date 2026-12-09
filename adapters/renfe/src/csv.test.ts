import { describe, expect, it } from "vitest";
import { forEachRow, splitLine } from "./csv.js";

function rows(text: string, columns: string[]): string[][] {
  const out: string[][] = [];
  forEachRow(text, (row) => out.push(columns.map((column) => row(column))));
  return out;
}

describe("splitLine", () => {
  it("splits plain fields without looking for quotes", () => {
    expect(splitLine("a,b,,d")).toEqual(["a", "b", "", "d"]);
  });

  it("keeps a comma inside quotes and unescapes doubled quotes", () => {
    expect(splitLine('1,"Alcalá, Estación","say ""hi"""')).toEqual(["1", "Alcalá, Estación", 'say "hi"']);
  });
});

describe("forEachRow", () => {
  it("reads by column name, whatever the column order", () => {
    expect(rows("b,a\n2,1\n4,3\n", ["a", "b"])).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  it("copes with a BOM, CRLF, blank lines and no final newline", () => {
    expect(rows("﻿a,b\r\n1,2\r\n\r\n3,4", ["a", "b"])).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  it("reads a column the file lacks, or a short row, as an empty string", () => {
    expect(rows("a,b\n1\n", ["a", "b", "c"])).toEqual([["1", "", ""]]);
  });

  it("reads nothing from an empty file", () => {
    expect(rows("", ["a"])).toEqual([]);
  });
});
