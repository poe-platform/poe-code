import assert from "node:assert/strict";
import test from "node:test";
import {formatQueryParts, type QueryOutputOptions} from "./query-output.js";

const options: QueryOutputOptions = {mode: "column", insertTable: "t", showHeaders: true, colSeparator: "|", rowSeparator: "\n", nullValue: "NULL", widths: [-5]};

for (const [mode, expected] of [
  ["column", "    n\n-----\n    1\n"],
  ["table", "+-------+\n|   n   |\n+-------+\n|     1 |\n+-------+\n"],
  ["box", "┌───────┐\n│   n   │\n├───────┤\n│     1 │\n└───────┘\n"],
  ["markdown", "|   n   |\n|-------|\n|     1 |\n"],
] as const) test(`sqlite negative widths align ${mode} output`, () => {
  const output = [...formatQueryParts({columns: ["n"], rows: [[1]]}, {...options, mode})].join("");
  assert.equal(output, expected);
});

test("sqlite mixed width signs align text and NULL independently", () => {
  const output = [...formatQueryParts({columns: ["a", "b"], rows: [["é", "ok"], [null, "z"]]}, {...options, widths: [-5, 4]})].join("");
  assert.equal(output, "    a  b   \n-----  ----\n    é  ok  \n NULL  z   \n");
});

test("sqlite negative width padding remains bounded", () => {
  const parts = formatQueryParts({columns: ["n"], rows: [[1]]}, {...options, widths: [-20000]});
  let length = 0;
  for (const part of parts) {
    assert.ok(part.length <= 8192);
    length += part.length;
  }
  assert.equal(length, 60003);
});
