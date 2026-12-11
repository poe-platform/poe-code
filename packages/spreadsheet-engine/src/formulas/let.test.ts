import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";

it.each([
  ["LET(_xlpm.x,1,SUM(_xlpm.x,3))", 4],
  ["LET(x,4,y,x+30,x+y)", 38],
  ["2+LET(x,8,LET(x,2,x+x)*x)", 34],
  ["LET(x,8,LET(y,x+2,y)+x)", 18],
  ["LET(x,8,LET(x,x+2,x)+x)", 18],
  ["LET(x,8,X)", 8],
  ["LET(x,{1;2;3},SUM(x))", 6],
  ["LET(x,1/0,x)", "#DIV/0!"],
  ["LET(x,1,x)+x", "#NAME?"],
  ["LET(x,y,y,1,x)", "#NAME?"],
  ["LET(x,1)", "#VALUE!"],
  ["LET(1,2,3)", "#VALUE!"]
])("evaluates lexical bindings in %s", (formula, value) => {
  expect(parseExpression(formula, { position: { sheet: "s", row: 0, column: 0 } }).ok).toBe(true);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, { own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
});

it("does not expose local bindings to referenced cells or workbook names", () => {
  const result = recalculateWorkbook({ names: [{ name: "global", expression: "=x" }], sheets: [{
    id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: "=LET(x,7,B1)", value: { kind: "blank" } },
      { row: 0, column: 1, formula: "=x", value: { kind: "blank" } },
      { row: 0, column: 2, formula: "=LET(x,7,global)", value: { kind: "blank" } }
    ]
  }] }, { own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } }, true);
  expect(result.sheets[0]!.cells.map(cell => cell.value)).toEqual(Array(3).fill({ kind: "error", value: "#NAME?" }));
});
