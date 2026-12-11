import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { serializeExpression } from "./serialization.js";
import { rewriteReferences } from "./rewriting.js";
import { parseFormula, relocateFormula } from "../workbook/updates/formula.js";

it.each([
  ["LAMBDA(x,x+1)(2)", 3],
  ["_xlfn.LAMBDA(_xlpm.x,_xlpm.x+1)(2)", 3],
  ["(LAMBDA(x,x+1))(2)*3", 9],
  ["2+LAMBDA(x,x*2)(3)^2", 38],
  ["LAMBDA(42)()", 42],
  ["LAMBDA(x,y,x-y)(7,2)", 5],
  ["LAMBDA(x,X+1)(2)", 3],
  ["LET(x,10,LAMBDA(x,y,x+y)(2,x))", 12],
  ["LET(y,10,LAMBDA(x,x+y)(2))", 12],
  ["LAMBDA(x,LAMBDA(x,x+1)(x)+x)(2)", 5],
  ["SUM(LAMBDA(x,x)({1;2;3}))", 6],
  ["LAMBDA(x,x+1)(1/0)", "#DIV/0!"],
  ["LAMBDA(x,x+1)(2)+x", "#NAME?"],
  ["LAMBDA(x,x)(1,2)", "#VALUE!"],
  ["LAMBDA(x,x)()", "#VALUE!"],
  ["LAMBDA(1,2)(3)", "#VALUE!"],
  ["LAMBDA(x,X,x)(1,2)", "#VALUE!"],
  ["LAMBDA()()", "#VALUE!"]
])("evaluates immediately invoked %s", (formula, value) => {
  const parsed = parseExpression(formula, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error("Invalid formula");
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" } }
  ] }] }, { own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
});

it("relocates references in both the LAMBDA body and its arguments", () => {
  const source = "=LAMBDA(x,x+A1)(B2)";
  const position = { sheet: "s", row: 0, column: 0 };
  const parsed = parseExpression(source, { position });
  if (!parsed.ok) throw new Error("Invalid formula");
  expect(rewriteReferences(parsed.document, { translation: "copy", position: { ...position, row: 2, column: 1 } }))
    .toBe("=LAMBDA(x,x+B3)(C4)");
  const expression = parseFormula(source, { sheets: [{ id: "s", name: "Sheet1", cells: [] }] }, "s")!;
  expect(relocateFormula(source, expression, 2, 1)).toBe("=LAMBDA(x,x+B3)(C4)");
});

it("counts invocation nodes and callee depth against formula limits", () => {
  const position = { sheet: "s", row: 0, column: 0 };
  expect(() => parseExpression("LAMBDA(x,x)(2)", { position, maximumNodes: 4 })).toThrow("node limit");
  expect(() => parseExpression("LAMBDA(x,x)(2)", { position, maximumDepth: 2 })).toThrow("depth limit");
  expect(() => parseExpression("LAMBDA(x,x)(".repeat(10000) + "2" + ")".repeat(10000), { position, maximumDepth: 8 })).toThrow("depth limit");
});
