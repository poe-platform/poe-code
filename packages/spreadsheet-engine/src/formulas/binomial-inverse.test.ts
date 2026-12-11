import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar, odfGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/BINOM.xlsx, BINOM.INV!D3/D4/D25 and issue_1731!B4:B7.
it.each([
  ["10,0.7,0", "#NUM!"], ["10,0.7,1", "#NUM!"],
  ["10,0,0.8", "#NUM!"], ["10,1,0.8", "#NUM!"],
  ["10,-0.1,0.8", "#NUM!"], ["10,1.1,0.8", "#NUM!"],
  ["10,0.7,-0.1", "#NUM!"], ["10,0.7,1.1", "#NUM!"],
  ["-1,0.7,0.8", "#NUM!"], ["10,0.7,0.8", 8],
  ["10.9,0.7,0.8", 8], ["0,0.7,0.8", 0],
  ['"10","0.7","0.8"', 8], ['10,"text",0.8', "#VALUE!"],
  ["10,#N/A,0.8", "#N/A"], ["10,0,#DIV/0!", "#DIV/0!"],
  ["10,0.7", "#N/A"], ["10,0.7,0.8,TRUE", "#N/A"]
] as const)("validates BINOM.INV(%s) independently of R quantiles", (args, expected) => {
  const source = `=_xlfn.BINOM.INV(${args})`;
  const parsed = parseExpression(source, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  const calculated = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(calculated.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expected } : { kind: "error", value: expected });
  expect(parsed.document.root).toMatchObject({ kind: "call", name: "BINOM.INV" });
  expect(serializeExpression(parsed.document, excelGrammar, false, true)).toBe(source);
});

it("keeps BINOM.INV distinct from CRITBINOM in OpenFormula", () => {
  const formula = "of:=COM.MICROSOFT.BINOM.INV(10;0.7;0)";
  const parsed = parseExpression(formula, { grammar: odfGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  expect(parsed.document.root).toMatchObject({ kind: "call", name: "BINOM.INV" });
  expect(serializeExpression(parsed.document, odfGrammar, false, true)).toBe(formula);
  const calculated = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" } },
    { row: 1, column: 0, formula: "=CRITBINOM(10,0.7,0)", value: { kind: "blank" } }
  ] }] }, context, true);
  expect(calculated.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "error", value: "#NUM!" }, { kind: "number", value: 0 }
  ]);
});

it.each([
  ["0,10,0.7", 0], ["1,10,0.7", 10],
  ["0.8,10,0", 0], ["0.8,10,1", 10], ["0.8,10,0.7", 8],
  ["0,10,0.7,FALSE", 10], ["1,10,0.7,FALSE", 0],
  ["0,10,0.7,TRUE,TRUE", 10]
] as const)("preserves native R.QBINOM(%s) through XLSX formula serialization", (args, expected) => {
  const formula = `=R.QBINOM(${args})`;
  const parsed = parseExpression(formula, { position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  expect(serializeExpression(parsed.document, excelGrammar, false, true)).toBe(`=_xlfngnumeric.R.QBINOM(${args})`);
  const calculated = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(calculated.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expected });
});

it.each(["2006", "2008"] as const)("recalculates XLSX %s binomial endpoints while preserving live formulas and input types", async version => {
  const cases = [
    [10, 0.7, 0, "#NUM!", 0], [10, 0.7, 1, "#NUM!", 10],
    [10, 0, 0.8, "#NUM!", 0], [10, 1, 0.8, "#NUM!", 10],
    [10, 0.7, 0.8, 8, 8], ["10", "0.7", "0.8", 8, 8]
  ] as const;
  const sheet = utils.aoa_to_sheet(cases.map(([n, p, alpha]) => [n, p, alpha]));
  for (let row = 1; row <= cases.length; row++) {
    sheet[`D${row}`] = { t: "n", v: 999, f: `_xlfn.BINOM.INV(A${row},B${row},C${row})` };
    sheet[`E${row}`] = { t: "n", v: 999, f: `_xlfngnumeric.R.QBINOM(C${row},A${row},B${row})` };
    sheet[`F${row}`] = { t: "n", v: 999, f: `IFERROR(ERROR.TYPE(D${row}),0)` };
  }
  sheet["!ref"] = `A1:F${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  const input = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const before = structuredClone(input);
  const calculated = recalculateWorkbook(input, context, true);
  const bytes = await createXlsxWriter(version)(calculated, [], context);
  expect(input).toEqual(before);
  const saved = read(bytes, { xlfn: true }).Sheets.S!;
  for (const [index, [, , , excel, native]] of cases.entries()) {
    const row = index + 1;
    for (const column of ["A", "B", "C"]) expect(saved[`${column}${row}`]).toMatchObject(sheet[`${column}${row}`]!);
    expect(saved[`D${row}`]).toMatchObject({ f: sheet[`D${row}`]!.f, t: typeof excel === "number" ? "n" : "e", v: typeof excel === "number" ? excel : 36 });
    expect(saved[`E${row}`]).toMatchObject({ f: sheet[`E${row}`]!.f, t: "n", v: native });
    expect(saved[`F${row}`]).toMatchObject({ f: sheet[`F${row}`]!.f, t: "n", v: typeof excel === "number" ? 0 : 6 });
  }
  const reopened = await readXlsx(bytes, context);
  expect(recalculateWorkbook(reopened, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(reopened.sheets[0]!.cells.map(cell => cell.value));
});
