import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";
import { excelGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

it.each([
  ['SORTBY({"Tea";"Coffee";"Cake"},{20;10;30},1)', 'Coffee,Tea,Cake'],
  ['SORTBY({"Tea";"Coffee";"Cake"},{20;10;30},-1)', 'Cake,Tea,Coffee'],
  ['SORTBY({"Tea";"Coffee";"Cake"},{20;10;30})', 'Coffee,Tea,Cake'],
  ['SORTBY({"Tea","Coffee","Cake"},{20,10,30})', 'Coffee,Tea,Cake'],
  ['SORTBY({"Tea";"Coffee";"Cake"},{1;1;1},1,{20;10;30},-1)', 'Cake,Tea,Coffee'],
  ['SORTBY({"Tea";"Coffee";"Cake"},{1;1;1})', 'Tea,Coffee,Cake'],
  ['SORTBY({1;2;3},{1;2})', '#VALUE!'],
  ['SORTBY({1;2;3},{1,2,3})', '#VALUE!'],
  ['SORTBY({1,2;3,4},{1,2;3,4})', '#VALUE!'],
  ['SORTBY({1;2},{1;2},0)', '#VALUE!'],
  ['SORTBY({1;2},{1;2},1.5)', '#VALUE!'],
  ['SORTBY({1;2},{1;2},1/0)', '#DIV/0!'],
  ['SORTBY({1;2},1/0)', '#DIV/0!'],
  ['SORTBY({1;2},{1;#N/A})', '#N/A'],
  ['SORTBY({#DIV/0!;2},{2;1})', '#DIV/0!'],
  ['SORTBY({1;2})', '#VALUE!']
])("evaluates %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "s", cells: [{
    row: 0, column: 0, formula: `=TEXTJOIN(",",0,${formula})`, value: { kind: "blank" }
  }] }] }, {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  }, true);
  const value = book.sheets[0]!.cells[0]!.value;
  // TEXTJOIN propagates errors in the sorted data as well as invalid arguments.
  expect(value).toEqual({ kind: expected.includes("#") ? "error" : "string", value: expected });
});

it("round trips Excel SORTBY function names", () => {
  const parsed = parseExpression("=_xlfn.SORTBY(A2:A4,B2:B4,-1)", {
    grammar: excelGrammar, position: { sheet: "s", row: 0, column: 4 }
  });
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  expect(parsed.document.root).toMatchObject({ kind: "call", name: "SORTBY" });
  expect(serializeExpression(parsed.document, excelGrammar, false, true)).toBe("=_xlfn.SORTBY(A2:A4,B2:B4,-1)");
});
