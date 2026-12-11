import { expect, it } from "vitest";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { defaultSsconvertLimits } from "../engine.js";

it.each(["PDURATION", "_xlfn.PDURATION"])("evaluates Excel %s domain errors before dependents", name => {
  const cases = [
    ["-0.2,100,200", "#NUM!"], ["0,100,200", "#NUM!"],
    ["0.2,0,200", "#NUM!"], ["0.2,100,0", "#NUM!"],
    ["0.2,-100,200", "#NUM!"], ["0.2,100,-200", "#NUM!"],
    ["0.2,-100,-200", "#NUM!"],
    ["0.2,100,200", Math.log(2) / Math.log1p(0.2)],
    ["0.2,100,100", 0], ["0.2,200,100", -Math.log(2) / Math.log1p(0.2)],
    ["1/0,100,200", "#DIV/0!"], ['0.2,"bad",200', "#VALUE!"],
    ["0.2,100,NA()", "#N/A"]
  ] as const;
  const cells = cases.map(([args], row) => {
    const parsed = parseExpression(`=${name}(${args})`, { grammar: excelGrammar, position: { sheet: "s", row, column: 0 } });
    if (!parsed.ok) throw new Error("Invalid test formula");
    return { row, column: 0, formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" as const } };
  });
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    ...cells,
    { row: 0, column: 1, formula: "=ERROR.TYPE(A1)", value: { kind: "blank" } },
    { row: 1, column: 1, formula: '=IFERROR(A1,"invalid")', value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  }, true);
  for (const [row, [, expected]] of cases.entries()) {
    expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 0)!.value).toEqual(
      typeof expected === "number" ? { kind: "number", value: expect.closeTo(expected, 12) } : { kind: "error", value: expected }
    );
  }
  expect(book.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value)).toEqual([
    { kind: "number", value: 6 }, { kind: "string", value: "invalid" }
  ]);
});
