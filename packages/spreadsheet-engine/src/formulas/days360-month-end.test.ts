import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel cached results: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// DATE_AND_TIME/DAYS_DAYS360.xlsx, Sheet1!D14/D48/D49/D58.
const cases = [
  [45351, 45716, 358], [45716, 45747, 30], [45351, 45382, 30],
  [45716, 45716, -2], [45658, 45688, 30]
] as const;

it("recalculates Excel US month ends and retains inputs, formulas and caches through XLSX", async () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: cases.flatMap(([start, end], row) => [
    { row, column: 0, value: { kind: "number", value: start } },
    { row, column: 1, value: { kind: "number", value: end } },
    { row, column: 2, formula: `=DAYS360(A${row + 1},B${row + 1})`, value: { kind: "blank" } }
  ]) }] };
  const input = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  const calculated = recalculateWorkbook(input, context, true);
  expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(cases.map(([, , value]) => ({ kind: "number", value })));
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = await readXlsx(bytes, context);
  for (const cell of input.sheets[0]!.cells) {
    const value = cell.formula ? { kind: "number", value: cases[cell.row]![2] } : cell.value;
    expect(saved.sheets[0]!.cells.find(item => item.row === cell.row && item.column === cell.column))
      .toMatchObject({ row: cell.row, column: cell.column, value,
        ...(cell.formula ? { formula: cell.formula, cachedResult: value, formulaDirty: false } : {}) });
  }
  const independent = read(bytes).Sheets.Checks!;
  cases.forEach(([start, end, value], row) => {
    expect(independent[`A${row + 1}`]).toMatchObject({ t: "n", v: start });
    expect(independent[`B${row + 1}`]).toMatchObject({ t: "n", v: end });
    expect(independent[`C${row + 1}`]).toMatchObject({ t: "n", v: value, f: `_xlfngnumeric.DAYS360(A${row + 1},B${row + 1})` });
  });
});

it.each([
  ["DAYS360(45747,45716)", -32], ["DAYS360(45716,45351)", -361],
  ["DAYS360(45716,45716,TRUE)", 0], ["DAYS360(45351,45716,TRUE)", 359],
  ["DAYS360(45716,45747,TRUE)", 32], ["DAYS360(45747,45716,TRUE)", -32],
  ["DAYS360(45351,45382,FALSE)", 30], ["DAYS360(45351,45382,2)", 30],
  ["DAYS360(1/0,45716)", "#DIV/0!"], ["DAYS360(45716,NA())", "#N/A"],
  ['DAYS360("invalid",45716)', "#VALUE!"],
  ["YEARFRAC(45351,45716,0)", 1], ["YEARFRAC(45716,45351,0)", 1]
] as const)("preserves ordered dates and independent controls: %s", (formula, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
});
