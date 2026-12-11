import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each([false, true])("preserves EOMONTH zero and blank inputs and XLSX caches (date1904=%s)", async date1904 => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // Excel's January-zero results: https://github.com/ironcalc/IronCalc/issues/1409.
  const cases = [
    ["EOMONTH(0,7)", "n", date1904 ? 243 : 244],
    ["EOMONTH(A1,7)", "n", date1904 ? 243 : 244],
    ["EOMONTH(A2,7)", "n", date1904 ? 243 : 244],
    ["EOMONTH(0,0)", "n", date1904 ? 30 : 31],
    ["EOMONTH(A1,0)", "n", date1904 ? 30 : 31],
    ["EOMONTH(A2,0)", "n", date1904 ? 30 : 31],
    ["EOMONTH(45292,1)", "n", date1904 ? 45350 : 45351],
    ["EOMONTH(0,-1)", date1904 ? "n" : "e", date1904 ? -1 : 36],
    ["EOMONTH(TRUE,0)", "e", 15],
    ["EDATE(0,7)", "n", 213]
  ] as const;
  const sheet = utils.aoa_to_sheet([[0], [], ["unchanged"], [true]]);
  for (let row = 0; row < cases.length; row++) sheet[`B${row + 1}`] = { t: "n", f: cases[row]![0] };
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  source.Workbook = { WBProps: { date1904 } };
  const input = write(source, { type: "buffer", bookType: "xlsx" });
  const book = await readXlsx(input, context);
  expect(book.dateSystem).toBe(date1904 ? "1904" : "1900");
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const output = read(await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context));
  expect(Boolean(output.Workbook?.WBProps?.date1904)).toBe(date1904);
  for (let row = 0; row < cases.length; row++) {
    const [f, t, v] = cases[row]!;
    expect(output.Sheets.Checks![`B${row + 1}`]).toMatchObject({ f, t, v });
  }
  for (const address of ["A1", "A3", "A4"]) expect(output.Sheets.Checks![address]).toMatchObject(sheet[address]);
  expect(output.Sheets.Checks!.A2).toBeUndefined();
});
