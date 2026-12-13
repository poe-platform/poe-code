import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Saved Excel caches: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// DATE_AND_TIME/DATE_around_1900.xlsx, Sheet1!A22 and A24.
it.each([false, true])("preserves YEARFRAC serial days and dependent caches (date1904=%s)", async date1904 => {
  const cases = [
    ["YEARFRAC(1,367,1)", date1904 ? 366 / 366 : 366 / 365],
    ["YEARFRAC(32,61,1)", date1904 ? 29 / 366 : 29 / 365],
    ["YEARFRAC(61,92,1)", 31 / (date1904 ? 366 : 365)],
    ["YEARFRAC(32,32,1)", 0],
    ["YEARFRAC(1,367,0)", 1],
    ["YEARFRAC(1,367,2)", (date1904 ? 366 : 365) / 360],
    ["YEARFRAC(1,367,3)", (date1904 ? 366 : 365) / 365],
    ["YEARFRAC(1,367,4)", 1],
    ["YEARFRAC(DATE(2023,1,1),DATE(2024,1,1),1)", 1],
    ["YEARFRAC(DATE(2024,2,1),DATE(2024,3,1),1)", 29 / 366],
    ["_xlfngnumeric.YEARFRAC(1,367,1)", 1],
    ["_xlfngnumeric.YEARFRAC(32,61,1)", date1904 ? 29 / 366 : 28 / 365]
  ] as const;
  const sheet = utils.aoa_to_sheet([]);
  for (const [row, [f]] of cases.entries()) {
    sheet[`A${row + 1}`] = { t: "n", f };
    sheet[`B${row + 1}`] = { t: "n", f: `A${row + 1}*2` };
  }
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new();
  source.Workbook = { WBProps: { date1904 } };
  utils.book_append_sheet(source, sheet, "Dates");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const cell of book.sheets[0]!.cells) expect(cell.value).toEqual({ kind: "blank" });
  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const saved = read(output).Sheets.Dates!;
  for (const [row, [f, expected]] of cases.entries()) {
    expect(saved[`A${row + 1}`], f).toMatchObject({ f, t: "n", v: expect.closeTo(expected, 13) });
    expect(saved[`B${row + 1}`], f).toMatchObject({ f: `A${row + 1}*2`, t: "n", v: expect.closeTo(expected * 2, 13) });
  }
});
