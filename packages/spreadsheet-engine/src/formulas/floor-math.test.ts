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
  ["10,7", 7], ["-10,7", -14], ["-10,-7", -14],
  ["-10,7,1", -7], ["-10,-7,-1", -7], ["-7.1", -8],
  ["10,0", 0], ["0.07,0.01", 0.07], ["-0.07,0.01", -0.07],
  ["-0.07,0.01,1", -0.07], ["10,-7", 7], ["10,7,1", 7],
  ["-10,7,0.5", -7], ["-14,7,1", -14], ["0,7", 0],
  ["7.1", 7], ['"10","7"', 7], ["-10,7,A1", -7]
] as const)("calculates Excel FLOOR.MATH(%s)", (args, expected) => {
  expect(calculate(`=_xlfn.FLOOR.MATH(${args})`)).toEqual({ kind: "number", value: expected });
});

it.each([
  ['2.5,"invalid"', "#VALUE!"], ["1,1/0", "#DIV/0!"],
  ["1,1,1/0", "#DIV/0!"], ["", "#N/A"], ["1,2,3,4", "#N/A"]
])("rejects invalid FLOOR.MATH(%s)", (args, expected) => {
  expect(calculate(`=_xlfn.FLOOR.MATH(${args})`)).toEqual({ kind: "error", value: expected });
});

it("preserves legacy Gnumeric FLOOR negative significance and zero errors", () => {
  expect(calculate("=FLOOR(-10,-7)", gnumericGrammar)).toEqual({ kind: "number", value: -7 });
  expect(calculate("=FLOOR(10,-7)", gnumericGrammar)).toEqual({ kind: "error", value: "#NUM!" });
  expect(calculate("=FLOOR(10,0)", gnumericGrammar)).toEqual({ kind: "error", value: "#DIV/0!" });
});

it.each([excelGrammar, odfGrammar])("exports the FLOOR.MATH namespace for $id", grammar => {
  const parsed = parseExpression("=FLOOR.MATH(-2.5,-2,1)", { position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  expect(serializeExpression(parsed.document, grammar, false)).toBe(grammar === excelGrammar
    ? "=_xlfn.FLOOR.MATH(-(2.5),-(2),1)" : "of:=COM.MICROSOFT.FLOOR.MATH(-(2.5);-(2);1)");
});
