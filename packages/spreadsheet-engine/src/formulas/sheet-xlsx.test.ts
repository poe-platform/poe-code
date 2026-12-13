import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel caches: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/INFORMATION/SHEET_SHEETS.xlsx, SHEET_SHEETS!B3/B10/B11.
it("recalculates uncached SHEET formulas and preserves XLSX errors, inputs and live dependents", async () => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const book = await readXlsx(await readFile(new URL("./fixtures/sheet.xlsx", import.meta.url)), context);
  const source = book.sheets[0]!;
  expect(source.cells).toHaveLength(7);
  for (const cell of source.cells) expect(cell.value).toEqual({ kind: "blank" });
  const input: Workbook = { ...book, sheets: [{ ...source, cells: [...source.cells,
    { row: 0, column: 1, value: { kind: "number", value: 0 } },
    { row: 1, column: 1, value: { kind: "string", value: "Checks" } },
    { row: 2, column: 1, value: { kind: "boolean", value: true } },
    { row: 3, column: 1, value: { kind: "error", value: "#DIV/0!" } },
    ...['=EXCEL.IFERROR(A1,"not a reference")', "=A2+1", "=ISNA(A3)", "=A6+1", "=SHEET(B1)",
      "=SHEET(B2)", "=SHEET(B3)", "=SHEET(B4)"].map((formula, row) =>
      ({ row, column: 2, formula, value: { kind: "blank" as const } }))
  ] }] };
  const output = await createXlsxWriter("2008")(recalculateWorkbook(input, context, true), [], context);
  const saved = read(output, { cellFormula: true }).Sheets.Checks!;
  expect(saved.A1).toMatchObject({ t: "e", v: 42 }); // #N/A
  expect(saved.A2).toMatchObject({ t: "e", v: 7 }); // #DIV/0!
  expect(saved.A3).toMatchObject({ t: "e", v: 42 });
  for (const address of ["A4", "A5", "A6", "A7", "C5", "C6", "C7", "C8"])
    expect(saved[address]).toMatchObject({ t: "n", v: 1 });
  expect(saved.C1).toMatchObject({ t: "s", v: "not a reference", f: 'IFERROR(A1,"not a reference")' });
  expect(saved.C2).toMatchObject({ t: "e", v: 7 });
  expect(saved.C3).toMatchObject({ t: "b", v: true });
  expect(saved.C4).toMatchObject({ t: "n", v: 2 });
  const reopened = await readXlsx(output, context);
  for (const cell of input.sheets[0]!.cells) {
    const after = reopened.sheets[0]!.cells.find(item => item.row === cell.row && item.column === cell.column)!;
    if (cell.formula) expect(after.formula).toBe(cell.formula);
    else expect(after.value).toEqual(cell.value);
  }
});
