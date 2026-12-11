import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

it("recalculates and saves AVERAGEA text arguments without changing formulas or input types", async () => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 1, operations: 10000 }
  };
  // Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // xlsx/tests/calc_tests/STATISTICAL/AVERAGE.xlsx, Sheet1!E28.
  const cases = [
    ['AVERAGEA(1,2,"5","CASE")', "#VALUE!"],
    ['AVERAGEA(1,2,"5")', 8 / 3],
    ['AVERAGEA(A1:A4)', 0.75],
    ['AVERAGEA(1,2,A4)', 1],
    ['AVERAGEA(1,2,"CA"&"SE")', "#VALUE!"],
    ['AVERAGEA(1,2,IF(TRUE(),"CASE","5"))', "#VALUE!"],
    ['AVERAGEA(1,2,A4&"")', "#VALUE!"],
    ['AVERAGEA(40,"6"&"0")', 50],
    ['AVERAGEA(1,2,IF(TRUE(),"5","CASE"))', 8 / 3],
    ['AVERAGEA(1,2,A3)', 1],
    ['AVERAGEA(TRUE(),3)', 2],
    ['AVERAGEA(FALSE(),3)', 1.5],
    ['AVERAGEA(A5:A6,3)', 4 / 3],
    ['AVERAGEA({1,2,"CASE"})', 1],
    ['AVERAGEA(A1:A7)', 4 / 6],
  ] as const;
  const inputs: CellValue[] = [
    { kind: "number", value: 1 }, { kind: "number", value: 2 },
    { kind: "string", value: "5" }, { kind: "string", value: "CASE" },
    { kind: "boolean", value: true }, { kind: "boolean", value: false }
  ];
  const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
    ...inputs.map((value, row) => ({ row, column: 0, value })),
    ...cases.map(([formula], row) => ({ row, column: 2, formula: `=${formula}`, value: { kind: "blank" as const } }))
  ] }] };
  const imported = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  const formulas = imported.sheets[0]!.cells.filter(cell => cell.column === 2).map(cell => cell.formula);
  const calculated = recalculateWorkbook(imported, context, true);
  const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
  for (const result of [calculated, saved]) {
    for (const [row, [formula, expected]] of cases.entries()) {
      const value = typeof expected === "number"
        ? { kind: "number", value: expect.closeTo(expected, 12) }
        : { kind: "error", value: expected };
      expect(result.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 2), formula)
        .toMatchObject({ formula: formulas[row], value, cachedResult: value, formulaDirty: false });
    }
    expect(result.sheets[0]!.cells.filter(cell => cell.column === 0).map(cell => cell.value)).toEqual(inputs);
  }
});
