import assert from "node:assert/strict";
import test from "node:test";
import {formatQueryParts, type QueryOutputOptions} from "./query-output.js";

const options: QueryOutputOptions = {mode: "column", insertTable: "t", showHeaders: true, colSeparator: "|", rowSeparator: "\n", nullValue: "😀", widths: []};

for (const [mode, expected] of [
  ["column", "n\n-\n😀\n"],
  ["table", "+---+\n| n |\n+---+\n| 😀 |\n+---+\n"],
  ["box", "┌───┐\n│ n │\n├───┤\n│ 😀 │\n└───┘\n"],
  ["markdown", "| n |\n|---|\n| 😀 |\n"],
] as const) test(`sqlite ${mode} measures supplementary text as one character`, () => {
  for (const value of ["😀", null, new TextEncoder().encode("😀")]) {
    assert.equal([...formatQueryParts({columns: ["n"], rows: [[value]]}, {...options, mode})].join(""), expected);
  }
});

test("sqlite aligned Unicode aliases and negative widths count characters", () => {
  assert.equal([...formatQueryParts({columns: ["😀"], rows: [[1]]}, options)].join(""), "😀\n-\n1\n");
  assert.equal([...formatQueryParts({columns: ["n"], rows: [["😀\né"]]}, {...options, widths: [-5]})].join(""), "    n\n-----\n    😀\n    é\n");
});

test("sqlite character widths preserve a surrogate pair at a fragment boundary", () => {
  const value = "a".repeat(4095) + "😀";
  const parts = [...formatQueryParts({columns: ["n"], rows: [[value]]}, options)];
  assert.ok(parts.every(part => part.length <= 8192));
  assert.equal(parts.join(""), "n" + " ".repeat(4095) + "\n" + "-".repeat(4096) + "\n" + value + "\n");
});

for (const [columns, expected] of [
  [["é"], "   é = 1\n"],
  [["é"], "  é = 1\n"],
  [["😀"], " 😀 = 1\n"],
  [["😀😀😀", "n"], "😀😀😀 = 1\n           n = 2\n"],
] as const) test(`sqlite line mode measures ${columns.join(",")} in UTF-8 bytes`, () => {
  const rows = [columns.length === 1 ? [1] : [1, 2]];
  assert.equal([...formatQueryParts({columns: [...columns], rows}, {...options, mode: "line"})].join(""), expected);
});

for (const [value, expected] of [
  ["é", "n\n-\né\n"],
  ["界", "n \n--\n界\n"],
  ["\u0300", "n\n-\n\u0300\n"],
  ["\u0301", "n\n-\n\u0301 \n"],
] as const) test(`sqlite aligned display width matches the shell table for ${JSON.stringify(value)}`, () => {
  assert.equal([...formatQueryParts({columns: ["n"], rows: [[value]]}, options)].join(""), expected);
});
