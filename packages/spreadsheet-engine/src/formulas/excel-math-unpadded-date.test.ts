import { expect, it } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Cell } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { recalculateWorkbook } from "./evaluator.js";

// Saved Excel caches in IronCalc cbb40012a4e3a69a989058ce0e24e17438668522:
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/{TRIGONOMETRIC,EXP_SIGN}.xlsx.
// The adjacent inputs are exactly "2024-01-10" and " 2024-01-10 ".
const cases: [string, "n" | "e", number][] = [
  ["SIN", "n", -0.6933047084002377],
  ["COS", "n", 0.7206445596201093],
  ["TAN", "n", -0.962061947384597],
  ["ASIN", "e", 36],
  ["ACOS", "e", 36],
  ["ATAN", "n", 1.5707742522270098],
  ["SINH", "e", 36],
  ["COSH", "e", 36],
  ["TANH", "n", 1],
  ["ASINH", "n", 11.41423156696443],
  ["ACOSH", "n", 11.414231566720787],
  ["ATANH", "e", 36],
  ["_xlfn.COT", "n", -1.0394341057959304],
  ["_xlfn.CSC", "n", -1.4423672418256681],
  ["_xlfn.SEC", "n", 1.3876466375145522],
  ["_xlfn.COTH", "n", 1],
  ["_xlfn.CSCH", "n", 0],
  ["_xlfn.SECH", "n", 0],
  ["_xlfn.ACOT", "n", 2.2074567886747998e-05],
  ["_xlfn.ACOTH", "n", 2.2074567893919094e-05],
  ["EXP", "e", 36],
  ["SIGN", "n", 1],
];
const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each(cases)("coerces unpadded date text in Excel %s scalars and references", (name, type, expected) => {
  for (const text of ["2024-01-10", " 2024-01-10 ", "45301", " 45301 "]) {
    const cells: Cell[] = [
      { row: 0, column: 0, value: { kind: "string", value: text } },
      { row: 1, column: 0, formula: `="${text}"`, value: { kind: "blank" } }
    ];
    for (const [row, argument] of [`"${text}"`, "A1", "A2", "IF(TRUE,A2,0)"].entries()) {
      const parsed = parseExpression(`=${name}(${argument})`, { grammar: excelGrammar, position: { sheet: "s", row, column: 1 } });
      if (!parsed.ok) throw new Error("Invalid test formula");
      cells.push({ row, column: 1, formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" } });
    }
    const values = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells }] }, context, true).sheets[0]!.cells.filter(cell => cell.column === 1);
    for (const cell of values) {
      if (text === " 2024-01-10 ") expect(cell.value).toEqual({ kind: "error", value: "#VALUE!" });
      else if (type === "e") expect(cell.value).toEqual({ kind: "error", value: "#NUM!" });
      else {
        expect(cell.value.kind).toBe("number");
        if (cell.value.kind === "number") expect(cell.value.value).toBeCloseTo(expected, 12);
      }
    }
  }
});

it("retains all date-text controls, formulas and typed caches through XLSX save/reload", async () => {
  const sheet = utils.aoa_to_sheet([["input"], [null], [null], [45301], [null], ["2024-01-10"], [" 2024-01-10 "]]);
  sheet.A2 = { t: "s", f: '"2024-01-10"' };
  sheet.A3 = { t: "s", f: '" 2024-01-10 "' };
  sheet.A4!.z = "yyyy-mm-dd";
  sheet.A5 = { t: "s", f: '"45301"' };
  for (const [index, [name]] of cases.entries()) {
    const column = utils.encode_col(index + 1);
    sheet[`${column}1`] = { t: "s", v: name };
    for (let row = 2; row <= 7; row++) sheet[`${column}${row}`] = { t: "n", f: `${name}(A${row})` };
  }
  sheet["!ref"] = `A1:${utils.encode_col(cases.length)}7`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false })), context);
  for (let pass = 0; pass < 2; pass++) {
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(output, { xlfn: true }).Sheets.Checks!;
    for (const [index, [name, type, expected]] of cases.entries()) {
      for (let row = 2; row <= 7; row++) {
        const cell = saved[`${utils.encode_col(index + 1)}${row}`]!;
        const padded = row === 3 || row === 7;
        expect.soft(cell, `${name} row ${row}`).toMatchObject({ f: `${name}(A${row})`, t: padded ? "e" : type });
        if (padded || type === "e") expect.soft(cell.v, `${name} row ${row}`).toBe(padded ? 15 : expected);
        else expect.soft(cell.v, `${name} row ${row}`).toBeCloseTo(expected, 12);
      }
    }
    for (const [row, text] of [[2, "2024-01-10"], [3, " 2024-01-10 "], [5, "45301"]] as const)
      expect(saved[`A${row}`]).toMatchObject({ f: `"${text}"`, t: "s", v: text });
    for (const address of ["A4", "A6", "A7"]) expect(saved[address]).toMatchObject({ t: sheet[address]!.t, v: sheet[address]!.v });
    book = await readXlsx(output, context);
  }
});
