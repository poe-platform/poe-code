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

it.each([
  ["IMPRODUCT(A1,B1)", "string", "0"],
  ["IMPRODUCT(7,A1)", "string", "0"],
  ["IMPRODUCT(A1,7)", "string", "0"],
  ["IMPRODUCT(A1:B1)", "string", "0"],
  ["IMPRODUCT(A1:C1)", "string", "0"],
  ["IMSUB(A1,B1)", "string", "0"],
  ["IMSUB(7,A1)", "string", "7"],
  ["IMSUB(A1,7)", "string", "-7"],
  ['IMSUB("2+i",A1)', "string", "2+i"],
  ['IMSUB(A1,"2+i")', "string", "-2-i"],
  ['IMPRODUCT("2+i","3+i")', "string", "5+5i"],
  ['IMSUB("2+i","3+i")', "string", "-1"],
  ['IMPRODUCT(A1,"")', "error", "#NUM!"],
  ['IMSUB(A1,"")', "error", "#NUM!"],
  ['IMPRODUCT(A1,"invalid")', "error", "#NUM!"],
  ['IMSUB("invalid",A1)', "error", "#NUM!"],
  ["IMPRODUCT(A1,NA())", "error", "#N/A"],
  ["IMSUB(A1,NA())", "error", "#N/A"],
  ["IMSUM(A1,7)", "string", "7"]
] as const)("evaluates blank complex operands in %s", (formula, kind, value) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 1, value: { kind: "blank" } },
    { row: 0, column: 2, value: { kind: "number", value: 7 } },
    { row: 0, column: 3, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells.find(cell => cell.formula)!.value).toEqual({ kind, value });
});

// Excel arithmetic reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/ENGINEERING/COMPLEXs.xlsx, Sheet2!C8/G8/C10/G10.
// Real-only complex result typing is independent of blank operand coercion.
it("preserves complex formulas, inputs and recalculated caches through XLSX", async () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
    { row: 1, column: 0, value: { kind: "number", value: 7 } },
    { row: 2, column: 0, value: { kind: "string", value: "2+i" } },
    { row: 2, column: 1, value: { kind: "string", value: "3+i" } },
    ...[0, 1, 2].flatMap(row => [
      { row, column: 2, formula: `=IMPRODUCT(A${row + 1},B${row + 1})`, value: { kind: "blank" as const } },
      { row, column: 3, formula: `=IMSUB(A${row + 1},B${row + 1})`, value: { kind: "blank" as const } },
      { row, column: 4, formula: `=IMREAL(C${row + 1})+IMREAL(D${row + 1})`, value: { kind: "blank" as const } }
    ])
  ] }] };
  const expected = [["0", "0", 0], ["0", "7", 7], ["5+5i", "-1", 4]];
  const input = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  const calculated = recalculateWorkbook(input, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = await readXlsx(bytes, context);
  const independent = read(bytes).Sheets.Checks!;
  for (const cell of input.sheets[0]!.cells) {
    const result = expected[cell.row]![cell.column - 2];
    const value = cell.formula ? { kind: typeof result === "string" ? "string" : "number", value: result } : cell.value;
    expect(saved.sheets[0]!.cells.find(item => item.row === cell.row && item.column === cell.column))
      .toMatchObject({ value, ...(cell.formula ? { formula: cell.formula, cachedResult: value, formulaDirty: false } : {}) });
    if (cell.formula) expect(independent[`${"CDE"[cell.column - 2]}${cell.row + 1}`])
      .toMatchObject({ t: typeof result === "string" ? "s" : "n", v: result, f: cell.formula.slice(1).toUpperCase() });
  }
  for (const address of ["A1", "B1", "B2"]) expect(independent[address]?.v).toBeUndefined();
  expect(independent.A2).toMatchObject({ t: "n", v: 7 });
  expect(independent.A3).toMatchObject({ t: "s", v: "2+i" });
  expect(independent.B3).toMatchObject({ t: "s", v: "3+i" });
});
