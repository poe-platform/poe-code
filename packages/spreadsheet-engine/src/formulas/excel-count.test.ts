import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

it.each([
  ['COUNT("Hola")', 0], ['COUNT(1,"Hola",2)', 2],
  ['COUNT("2")', 1], ['COUNT(TRUE,FALSE)', 2], ['COUNT(A1:A3)', 1],
  ['COUNT(A1)', 0], ['COUNT(A3)', 0], ['COUNT(1/0)', 0], ['COUNTA("Hola")', 1],
  ['COUNT({"Hola",2,TRUE})', 1], ['COUNT("Ho"&"la",2)', 1],
  ['COUNT("")', 0], ['COUNT("",1)', 1],
  ['SUM(1,"Hola",2)', "#VALUE!"], ['AVERAGE(1,"Hola",2)', "#VALUE!"],
  ['_xlfngnumeric.COUNT("Hola")', "#VALUE!"], ['_xlfngnumeric.COUNT(1,"Hola",2)', "#VALUE!"],
] as const)("recalculates imported Excel %s as %s and preserves its identity", (expression, value) => {
  const position = { sheet: "s", row: 0, column: 1 };
  const parsed = parseExpression(`=${expression}`, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false, true);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, value: { kind: "string", value: "Hola" } },
    { row: 1, column: 0, value: { kind: "number", value: 2 } },
    { row: 2, column: 0, value: { kind: "boolean", value: true } },
    { row: 0, column: 1, formula, value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  }, true);
  expect(book.sheets[0]!.cells.at(-1)!.value).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
  const internal = parseExpression(formula, { position });
  if (!internal.ok) throw new Error("Invalid internal formula");
  expect(serializeExpression(internal.document, excelGrammar, false, true)).toBe(`=${expression}`);
});
