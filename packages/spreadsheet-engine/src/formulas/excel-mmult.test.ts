import { expect, it } from "vitest";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 },
  own() {}
};

function calculate(source: string, value: CellValue = { kind: "blank" }, grammar = excelGrammar) {
  const parsed = parseExpression(source, { grammar, position: { sheet: "s", row: 1, column: 0 }, arrayStringLiterals: true });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 3 } },
    { row: 0, column: 1, value },
    { row: 1, column: 0, formula, arrayStringLiterals: true, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context).sheets[0]!.cells.find(cell => cell.row === 1)!.value;
}

for (const formula of ["=MMULT(A1:B1,{20;100})", "=MMULT({20,100},TRANSPOSE(A1:B1))"]) {
  it.each<CellValue>([
    { kind: "string", value: "Pending" },
    { kind: "string", value: "0" },
    { kind: "string", value: "" },
    { kind: "blank" },
    { kind: "boolean", value: false },
    { kind: "boolean", value: true }
  ])(`rejects nonnumeric members in ${formula}: %j`, value => {
    expect(calculate(formula, value)).toEqual({ kind: "error", value: "#VALUE!" });
  });

  it(`accepts actual zero and propagates errors in ${formula}`, () => {
    expect(calculate(formula, { kind: "number", value: 0 })).toEqual({ kind: "number", value: 60 });
    expect(calculate(formula, { kind: "error", value: "#DIV/0!" })).toEqual({ kind: "error", value: "#DIV/0!" });
  });
}

it.each([
  ['=MMULT({3,"Pending"},{20;100})', { kind: "error", value: "#VALUE!" }],
  ['=MMULT({3,"0"},{20;100})', { kind: "error", value: "#VALUE!" }],
  ['=MMULT({3,0},{20,100})', { kind: "error", value: "#VALUE!" }],
  ['=INDEX(MMULT({2,1;1,2},{1;3}),2,1)', { kind: "number", value: 7 }]
] as const)("evaluates Excel matrix formula %s", (formula, expected) => {
  expect(calculate(formula)).toEqual(expected);
});

it("preserves native Gnumeric matrix coercion", () => {
  expect(calculate("=MMULT(A1:B1,{20;100})", { kind: "string", value: "Pending" }, gnumericGrammar))
    .toEqual({ kind: "number", value: 60 });
});

it("exports the Excel function name after internal serialization", () => {
  const position = { sheet: "s", row: 1, column: 0 };
  const parsed = parseExpression("=MMULT(A1:B1,{20;100})", { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const internal = parseExpression(serializeExpression(parsed.document, gnumericGrammar, false), { position });
  if (!internal.ok) throw new Error("Invalid internal formula");
  expect(serializeExpression(internal.document, excelGrammar, false)).toBe("=MMULT(A1:B1,{20;100})");
});
