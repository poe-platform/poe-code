import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

it("recalculates and saves MINA/MAXA text errors and dependents while preserving inputs and formulas", async () => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 1, operations: 10000 }
  };
  // Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // xlsx/tests/calc_tests/STATISTICAL/MINA_MAXA.xlsx, Sheet1!G13.
  const cases = [
    ['MINA(1,"Hola")', "#VALUE!"],
    ['MAXA(-1,"Hola")', "#VALUE!"],
    ['MINA(1,"-2")', -2],
    ['MAXA(-1,"2")', 2],
    ['MINA(1,A1)', 0],
    ['MAXA(-1,A1)', 0],
    ['MINA(1,A2)', 0],
    ['MAXA(-1,A3)', 0],
    ['MINA(1,"Ho"&"la")', "#VALUE!"],
    ['MAXA(-1,IF(TRUE(),"Hola","2"))', "#VALUE!"],
    ['MINA(1,A1&"")', "#VALUE!"],
    ['MAXA(-1,A1&"")', "#VALUE!"],
    ['MINA(2,TRUE())', 1],
    ['MINA(2,FALSE())', 0],
    ['MAXA(-1,TRUE())', 1],
    ['MAXA(-1,FALSE())', 0],
    ['MINA(2,A4:A5)', 0],
    ['MAXA(-1,A4:A5)', 1],
    ['MINA(1,A1:A3)', 0],
    ['MAXA(-1,A1:A3)', 0],
    ['MINA({1,"Hola"})', 0],
    ['MAXA({-1,"Hola"})', 0],
    ['IFERROR(B1,99)', 99],
    ['IFERROR(B2,99)', 99],
    ['B1+1', "#VALUE!"],
    ['B2+1', "#VALUE!"],
  ] as const;
  const inputs: CellValue[] = [
    { kind: "string", value: "Hola" },
    { kind: "string", value: "-2" }, { kind: "string", value: "2" },
    { kind: "boolean", value: true }, { kind: "boolean", value: false }
  ];
  const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
    ...inputs.map((value, row) => ({ row, column: 0, value })),
    ...cases.map(([formula], row) => ({ row, column: 1, formula: `=${formula}`, value: { kind: "blank" as const } }))
  ] }] };
  const imported = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  const formulas = imported.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.formula);
  const calculated = recalculateWorkbook(imported, context, true);
  const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
  for (const result of [calculated, saved]) {
    for (const [row, [formula, expected]] of cases.entries()) {
      const value = { kind: typeof expected === "number" ? "number" : "error", value: expected };
      expect(result.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1), formula)
        .toMatchObject({ formula: formulas[row], value, cachedResult: value, formulaDirty: false });
    }
    expect(result.sheets[0]!.cells.filter(cell => cell.column === 0).map(cell => cell.value)).toEqual(inputs);
  }
});
