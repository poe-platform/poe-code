import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar, odfGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
  own() {}
};

function calculate(source: string, grammar = excelGrammar) {
  const parsed = parseExpression(source, { grammar, position: { sheet: "s", row: 0, column: 1 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 1.9 } },
    { row: 0, column: 1, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context).sheets[0]!.cells.find(cell => cell.column === 1)!.value;
}

it.each([
  ["2.5,1", 3], ["-2.5,-2", -2], ["0.234,0.01", 0.24],
  ["-8945,-162,0", -8910], ["-14656,-2657,0", -13285],
  ["2.5", 3], ["-2.5", -2], ["2.5,-2", 4],
  ["-2.5,2,1", -4], ["-2.5,-2,-1", -4], ["-2.5,2,0.5", -4],
  ["2.5,2,1", 4], ["-4,2,1", -4], ["0,2", 0], ["2.5,0", 0],
  ["-0.234,-0.01,1", -0.24], ["0.07,0.01", 0.07],
  ['"2.5","2"', 4], ["-2.5,2,A1", -4]
] as const)("calculates Excel CEILING.MATH(%s)", (args, expected) => {
  expect(calculate(`=_xlfn.CEILING.MATH(${args})`)).toEqual({ kind: "number", value: expected });
});

it.each([
  ['2.5,"invalid"', "#VALUE!"], ["1,1/0", "#DIV/0!"],
  ["1,1,1/0", "#DIV/0!"], ["", "#N/A"], ["1,2,3,4", "#N/A"]
])("rejects invalid CEILING.MATH(%s)", (args, expected) => {
  expect(calculate(`=_xlfn.CEILING.MATH(${args})`)).toEqual({ kind: "error", value: expected });
});

it("preserves ODS CEILING modes and legacy negative significance", () => {
  expect(calculate("of:=CEILING(-2.5;-2)", odfGrammar)).toEqual({ kind: "number", value: -2 });
  expect(calculate("of:=CEILING(-2.5;-2;1)", odfGrammar)).toEqual({ kind: "number", value: -4 });
  expect(calculate("=CEILING(-2.5,-2)", gnumericGrammar)).toEqual({ kind: "number", value: -4 });
});

it.each([excelGrammar, odfGrammar])("exports the CEILING.MATH namespace for $id", grammar => {
  const parsed = parseExpression("=CEILING.MATH(-2.5,-2,1)", { position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  expect(serializeExpression(parsed.document, grammar, false)).toBe(grammar === excelGrammar
    ? "=_xlfn.CEILING.MATH(-(2.5),-(2),1)" : "of:=COM.MICROSOFT.CEILING.MATH(-(2.5);-(2);1)");
});
