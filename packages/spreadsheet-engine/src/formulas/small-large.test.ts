import { describe, expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

describe.each(["SMALL", "LARGE"])("%s scalar coercion", name => {
  it.each([
    ['"3.4",1', 3.4], ["TRUE,1", 1], ["FALSE,1", 0], ["TRUE(),1", 1],
    ["1=2,1", 0], ['"3"&".4",1', 3.4], ["3.4,1", 3.4],
    ['"Hello",1', "#VALUE!"], ['"",1', "#VALUE!"],
    ['"3.4",0', "#NUM!"], ['"3.4",2', "#NUM!"],
    ["A1,1", "#NUM!"], ["A2,1", "#NUM!"], ["A3,1", "#NUM!"],
    ["A4,1", "#NUM!"], ["A1:A4,1", "#NUM!"], ["A1:A5,1", 7],
    ['{"3.4",TRUE,FALSE},1', "#NUM!"], ['{"Hello",7},1', 7],
    ["NA(),1", "#N/A"], ["{1,#N/A},1", "#N/A"], ["{1,2,3},2", 2],
    ["{1,2,3},1", name === "SMALL" ? 1 : 3]
  ] as const)("evaluates %s", (args, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "3.4" } },
      { row: 1, column: 0, value: { kind: "boolean", value: true } },
      { row: 2, column: 0, value: { kind: "boolean", value: false } },
      { row: 3, column: 0, value: { kind: "string", value: "Hello" } },
      { row: 4, column: 0, value: { kind: "number", value: 7 } },
      { row: 0, column: 1, value: { kind: "blank" }, formula: `=${name}(${args})`, arrayStringLiterals: true }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells.find(cell => cell.column === 1)!.value).toEqual(
      typeof expected === "number" ? { kind: "number", value: expected } : { kind: "error", value: expected }
    );
  });
});

describe.each(["SMALL", "LARGE"])("%s Excel ranks", name => {
  // Microsoft 365 oracle: IronCalc SMALL_LARGE_issue_1815.xlsx, B8:B59.
  it.each([
    ["0", "#NUM!", "#NUM!"], ["0.5", "#NUM!", "#NUM!"],
    ["0.999", "#NUM!", "#NUM!"], ["1", 1, 8], ["1.2", 1, 5],
    ["1.5", 1, 5], ["1.9", 1, 5], ["2", 3, 5], ["2.5", 3, 3],
    ["3.999", 5, 1], ["4", 8, 1], ["4.0001", "#NUM!", "#NUM!"],
    ["4.5", "#NUM!", "#NUM!"], ["-3.2", "#NUM!", "#NUM!"],
    ["TRUE", 1, 8], ["FALSE", "#NUM!", "#NUM!"], ['"2"', 3, 5],
    ['"abc"', "#VALUE!", "#VALUE!"], ["", "#NUM!", "#NUM!"],
    ["1/0", "#DIV/0!", "#DIV/0!"], ["NA()", "#N/A", "#N/A"]
  ] as const)("validates and rounds rank %s", (rank, small, large) => {
    const parsed = parseExpression(`=${name}({1,3,5,8},${rank})`, {
      grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 }
    });
    if (!parsed.ok) throw new Error("Invalid test formula");
    const formula = serializeExpression(parsed.document, gnumericGrammar, false);
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula, value: { kind: "blank" } }
    ] }] }, context, true).sheets[0]!.cells[0]!.value;
    const expected = name === "SMALL" ? small : large;
    expect(result).toEqual(typeof expected === "number"
      ? { kind: "number", value: expected } : { kind: "error", value: expected });
  });
});

it.each([["SMALL", 3], ["LARGE", 5]] as const)("preserves native %s fractional rounding", (name, expected) => {
  // Gnumeric 1.12.61 plugins/fn-stat/functions.c: gnm_kth rounds ranks >= 1 up.
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=${name}({1,3,5,8},1.9)`, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
  expect(result).toEqual({ kind: "number", value: expected });
});
