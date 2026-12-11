import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

it.each([
  ["2,3", "$C$2"], ["2,3,1", "$C$2"], ["2,3,2", "C$2"],
  ["2,3,3", "$C2"], ["2,3,4", "C2"],
  ["2,3,1,FALSE", "R2C3"], ["2,3,2,FALSE", "R2C[3]"],
  ["2,3,3,FALSE", "R[2]C3"], ["2,3,4,FALSE", "R[2]C[3]"],
  ["2,3,1.9", "$C$2"], ["2,3,4.9", "C2"], ["2,3,5.9", "#VALUE!"],
  ['2,3,"4.9"', "C2"], ['2,3,"5"', "#VALUE!"],
  ["2,3,TRUE", "$C$2"], ["2,3,FALSE", "#VALUE!"],
  ["2,3,0", "#VALUE!"], ["2,3,-1", "#VALUE!"], ["2,3,0.9", "#VALUE!"],
  ["2,3,9", "#VALUE!"], ["2,3,#N/A", "#N/A"],
  ["2,3,5", "#VALUE!"], ["2,3,6", "#VALUE!"],
  ["2,3,7", "#VALUE!"], ["2,3,8", "#VALUE!"],
  ["2,3,5,FALSE", "#VALUE!"], ["2,3,6,FALSE", "#VALUE!"],
  ["2,3,7,FALSE", "#VALUE!"], ["2,3,8,FALSE", "#VALUE!"],
] as const)("validates Excel ADDRESS(%s) after integer coercion", (args, value) => {
  const position = { sheet: "s", row: 0, column: 0 };
  const parsed = parseExpression(`=ADDRESS(${args})`, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false, true);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { ...position, formula, value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: value.startsWith("#") ? "error" : "string", value });
  const internal = parseExpression(formula, { position });
  if (!internal.ok) throw new Error("Invalid internal formula");
  expect(serializeExpression(internal.document, excelGrammar, false, true)).toBe(`=ADDRESS(${args})`);
});

// Gnumeric 1.12.61 plugins/fn-lookup/functions.c explicitly accepts modes 5..8.
it.each([
  [5, "$C$2", "R2C3"], [6, "C$2", "R2C[3]"],
  [7, "$C2", "R[2]C3"], [8, "C2", "R[2]C[3]"]
] as const)("retains native ADDRESS mode %s across Excel serialization", (mode, a1, r1c1) => {
  for (const [style, value] of [["TRUE", a1], ["FALSE", r1c1]]) {
    const formula = `=ADDRESS(2,3,${mode},${style})`;
    const position = { sheet: "s", row: 0, column: 0 };
    const parsed = parseExpression(formula, { position });
    if (!parsed.ok) throw new Error("Invalid native formula");
    const excel = serializeExpression(parsed.document, excelGrammar, false, true);
    expect(excel).toBe(`=_xlfngnumeric.ADDRESS(2,3,${mode},${style})`);
    const imported = parseExpression(excel, { grammar: excelGrammar, position });
    if (!imported.ok) throw new Error("Invalid exported formula");
    expect(serializeExpression(imported.document, gnumericGrammar, false, true)).toBe(formula);
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula, value: { kind: "blank" } }
    ] }] }, {
      own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" }
    }, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "string", value });
  }
});
