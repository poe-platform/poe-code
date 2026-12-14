import { expect, it } from "vitest";
import { parseExpression } from "./parser.js";
import { excelGrammar, odfGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { defaultSsconvertLimits } from "../engine.js";
import { serializeExpression } from "./serialization.js";

const position = { sheet: "S", row: 0, column: 0 };

it.each([
  "=LET(_xlpm.local,2,_xlpm.local+1)",
  "=LAMBDA(_xlpm.local,_xlpm.local+1)(2)",
  "=MAKEARRAY(2,2,LAMBDA(_xlpm.rowN,_xlpm.colN,_xlpm.rowN*10+_xlpm.colN))",
  "=LET(local,2,local+1)",
  "=LAMBDA(local,local+1)(2)",
  "=MAKEARRAY(2,2,LAMBDA(rowN,colN,rowN*10+colN))",
  "=LET(_xlpm.local,2,LET(_xlpm.local,3,_xlpm.local)+_xlpm.local)",
  "=LAMBDA(_xlop.local,ISOMITTED(_xlpm.local))()",
  "=Rate.Commission*10",
  "='Remote'!Rate.Commission+Rate.Commission",
  "=SUM('Budget-2026'!A1:B2)"
])("preserves identifiers through OpenFormula: %s", source => {
  const original = parseExpression(source, { position, grammar: excelGrammar });
  expect(original.ok).toBe(true);
  if (!original.ok) return;
  const odf = serializeExpression(original.document, odfGrammar, false, true);
  const restored = parseExpression(odf, { position, grammar: odfGrammar });
  expect(restored.ok, odf).toBe(true);
  if (!restored.ok) return;
  expect(serializeExpression(restored.document, excelGrammar, false, true, { relativeSheets: "fixed" }))
    .toBe(serializeExpression(original.document, excelGrammar, false, true));
});

const context = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

it.each([
  ["LET(_xlpm.local,2,_xlpm.local+1)", 3],
  ["LAMBDA(_xlpm.local,_xlpm.local+1)(2)", 3],
  ["LET(local,2,local+1)", 3],
  ["LAMBDA(local,local+1)(2)", 3],
  ["LET(_xlpm.local,2,LET(_xlpm.local,3,_xlpm.local)+_xlpm.local)", 5],
  ["LET(_xlpm.local,2,LAMBDA(_xlpm.local,_xlpm.local+1)(5)+_xlpm.local)", 8],
  ["LET(_xlpm.local,2,LAMBDA(_xlpm.other,_xlpm.local+_xlpm.other)(5))", 7],
  ["LAMBDA(_xlop.local,ISOMITTED(_xlpm.local))()", true],
  ["LAMBDA(_xlop.local,_xlpm.local+1)(2)", 3]
])("recalculates OpenFormula lexical scope: %s", (formula, value) => {
  const original = parseExpression("=" + formula, { position, grammar: excelGrammar });
  if (!original.ok) throw new Error(original.diagnostic.message);
  const odf = serializeExpression(original.document, odfGrammar, false, true);
  const book = recalculateWorkbook({ sheets: [{ id: "S", name: "S", cells: [
    { row: 0, column: 0, formula: odf, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: typeof value === "boolean" ? "boolean" : "number", value });
});

it("keeps formula parsing bounded and cancellable for persisted names", () => {
  const source = "of:=LET(_xlpm.local;2;_xlpm.local+1)";
  for (const limits of [{ maximumLength: 8 }, { maximumDepth: 1 }, { maximumNodes: 2 }])
    expect(() => parseExpression(source, { position, ...limits })).toThrow("limit");
  const controller = new AbortController();
  const reason = new Error("cancel parsing");
  expect(() => parseExpression(source, { position, signal: controller.signal,
    onWork() { controller.abort(reason); } })).toThrow(reason);
});

it.each(["Rate.Commission", "_xlpm.local"])("keeps lexical, sheet and workbook bindings distinct for %s", name => {
  const original = parseExpression(`=LET(_xlpm.local,2,_xlpm.local)+'Remote'!${name}+${name}`,
    { position, grammar: excelGrammar });
  if (!original.ok) throw new Error(original.diagnostic.message);
  const formula = serializeExpression(original.document, odfGrammar, false, true);
  const book = recalculateWorkbook({ names: [
    { name, expression: "=9" }, { name, expression: "=11", sheet: "Remote" }
  ], sheets: [
    { id: "S", name: "S", cells: [{ row: 0, column: 0, formula, value: { kind: "blank" } }] },
    { id: "Remote", name: "Remote", cells: [] }
  ] }, { ...context, limits: { ...context.limits, cells: 10, operations: 10000, formulaDepth: 32 } }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 22 });
  expect(book.names).toEqual([
    { name, expression: "=9" }, { name, expression: "=11", sheet: "Remote" }
  ]);
});

it.each(["_xlpm.", ""])("recalculates a finite OpenFormula MAKEARRAY with %s locals", prefix => {
  const row = prefix + "rowN", column = prefix + "colN";
  const formula = `of:=ORG.GNUMERIC.MAKEARRAY(2;2;ORG.GNUMERIC.LAMBDA(${row};${column};${row}*10+${column}))`;
  const book = { sheets: [{ id: "S", name: "S", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" as const } }
  ], formulaGroups: [{ id: "array", kind: "array" as const, range: { startRow: 0, startColumn: 0, endRow: 1, endColumn: 1 }, expression: formula }] }] };
  const calculated = recalculateWorkbook(book, context, true);
  expect(calculated.sheets[0]!.cells.map(cell => cell.value)).toEqual([11, 12, 21, 22].map(value => ({ kind: "number", value })));
  expect(() => recalculateWorkbook(book, { ...context, limits: { ...context.limits, cells: 3 } }, true)).toThrow("limit");
});
