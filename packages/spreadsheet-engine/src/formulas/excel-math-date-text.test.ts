import { expect, it } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { recalculateWorkbook } from "./evaluator.js";

const names = ["SIN", "COS", "TAN", "SIGN", "EXP", "ASIN", "ACOS", "ATAN", "SINH", "COSH", "TANH", "ASINH", "ACOSH", "ATANH", "COT", "CSC", "SEC", "COTH", "CSCH", "SECH", "ACOT", "ACOTH"];
const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each(names)("rejects date text in Excel %s while preserving native coercion", name => {
  for (const argument of ['" 2024-01-10 "', "A1", 'IF(TRUE,A1,0)']) {
    const parsed = parseExpression(`=${name}(${argument})`, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 1 } });
    if (!parsed.ok) throw new Error("Invalid test formula");
    const formula = serializeExpression(parsed.document, gnumericGrammar, false);
    const book = { sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula: '= " 2024-01-10 "', value: { kind: "blank" as const } },
      { row: 0, column: 1, formula, value: { kind: "blank" as const } }
    ] }] };
    expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[1]!.value).toEqual({ kind: "error", value: "#VALUE!" });
    book.sheets[0]!.cells[1]!.formula = `=${name}(${argument})`;
    expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[1]!.value).not.toEqual({ kind: "error", value: "#VALUE!" });
  }
});

// Reduced coverage from IronCalc TRIGONOMETRIC.xlsx and EXP_SIGN.xlsx date-text rows.
it("roundtrips typed VALUE caches, live formulas, date functions and numeric controls", async () => {
  const sheet = utils.aoa_to_sheet([[true], [false], [null], [45301], ["100"], [" 2024-01-10 "]]);
  sheet.A3 = { t: "s", f: '" 2024-01-10 "' };
  sheet.A4!.z = "yyyy-mm-dd";
  const cases: [string, string, number][] = names.map(name => [
    `${["COT", "CSC", "SEC", "COTH", "CSCH", "SECH", "ACOT", "ACOTH"].includes(name) ? "_xlfn." : ""}${name}(A3)`, "e", 15
  ]);
  cases.push(["SIGN(A4)", "n", 1], ["SIN(A4)", "n", Math.sin(45301)], ["SIGN(A5)", "n", 1], ['EXP("0")', "n", 1],
    ["DATEVALUE(A3)", "n", 45301], ['YEAR("2024-01-10")', "n", 2024], ["SIN(A6)", "e", 15]);
  for (const [row, [f]] of cases.entries()) sheet[`B${row + 1}`] = { t: "n", f };
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false })), context);
  for (let pass = 0; pass < 2; pass++) {
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(output, { xlfn: true }).Sheets.Checks!;
    for (const [row, [f, t, v]] of cases.entries()) {
      expect(saved[`B${row + 1}`]).toMatchObject({ f, t });
      expect(saved[`B${row + 1}`]!.v).toBeCloseTo(v, 12);
    }
    expect(saved.A3).toMatchObject({ f: '" 2024-01-10 "', t: "s", v: " 2024-01-10 " });
    for (const address of ["A1", "A2", "A4", "A5", "A6"]) expect(saved[address]).toMatchObject({ t: sheet[address]!.t, v: sheet[address]!.v });
    book = await readXlsx(output, context);
  }
});

it("applies Excel numeric coercion to each array element", () => {
  const formula = '=EXCEL.SIGN(A1:A4)';
  const output = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks",
    formulaGroups: [{ id: "a", kind: "array", expression: formula,
      range: { startRow: 0, endRow: 3, startColumn: 1, endColumn: 1 } }],
    cells: [
      { row: 0, column: 0, value: { kind: "string", value: " 2024-01-10 " } },
      { row: 1, column: 0, value: { kind: "string", value: "100" } },
      { row: 2, column: 0, value: { kind: "number", value: 45301 } },
      { row: 3, column: 0, value: { kind: "string", value: "2024-01-10" } },
      { row: 0, column: 1, formula, formulaGroup: "a", value: { kind: "blank" } }
    ] }] }, context, true);
  expect(output.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value)).toEqual([
    { kind: "error", value: "#VALUE!" }, { kind: "number", value: 1 }, { kind: "number", value: 1 }, { kind: "number", value: 1 }
  ]);
});
