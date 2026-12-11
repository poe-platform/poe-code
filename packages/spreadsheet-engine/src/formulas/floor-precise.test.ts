import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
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

// Excel caches in IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/FLOOR_CEILING.xlsx, FLOOR rows 50 onward.
it.each([
  ["10,7", 7], ["-10,7", -14], ["-10,-7", -14], ["10,-7", 7],
  ["-7.1", -8], ["10,0", 0], ["0.07,0.01", 0.07],
  ["10", 10], ["0,-7", 0], ["-14,-7", -14], ["-0.07,0.01", -0.07],
  ['"10","-7"', 7], ["A1", 1]
] as const)("calculates uncached Excel FLOOR.PRECISE(%s)", (args, expected) => {
  expect(calculate(`=_xlfn.FLOOR.PRECISE(${args})`)).toEqual({ kind: "number", value: expected });
});

it.each([
  ['10,"invalid"', "#VALUE!"], ["1,1/0", "#DIV/0!"],
  ["1/0,0", "#DIV/0!"], ["0,1/0", "#DIV/0!"],
  ["", "#N/A"], ["1,2,3", "#N/A"]
])("rejects invalid FLOOR.PRECISE(%s)", (args, expected) => {
  expect(calculate(`=_xlfn.FLOOR.PRECISE(${args})`)).toEqual({ kind: "error", value: expected });
});

it("preserves legacy Gnumeric FLOOR semantics", () => {
  expect(calculate("=FLOOR(-10,-7)", gnumericGrammar)).toEqual({ kind: "number", value: -7 });
  expect(calculate("=FLOOR(10,-7)", gnumericGrammar)).toEqual({ kind: "error", value: "#NUM!" });
  expect(calculate("=FLOOR(10,0)", gnumericGrammar)).toEqual({ kind: "error", value: "#DIV/0!" });
});

it("round trips the recognized Excel formula name without replacing it with its value", () => {
  const parsed = parseExpression("=_xlfn.FLOOR.PRECISE(-10,-7)", { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const internal = serializeExpression(parsed.document, gnumericGrammar, false);
  const reparsed = parseExpression(internal, { grammar: gnumericGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!reparsed.ok) throw new Error("Invalid stored formula");
  const exported = serializeExpression(reparsed.document, excelGrammar, false);
  expect(exported).toBe("=_xlfn.FLOOR.PRECISE(-((10)),-((7)))");
  expect(calculate(exported)).toEqual({ kind: "number", value: -14 });
});
