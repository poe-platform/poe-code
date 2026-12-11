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

// Excel oracle: IronCalc issue 610, YEARFRAC_DATEDIF_issue_610.xlsx rows 15:20,
// revision cbb40012a4e3a69a989058ce0e24e17438668522.
it.each([false, true])("saves DATEDIF invalid units as NUM errors with date1904=%s", async date1904 => {
  const units = ['5', '"abc"', 'TRUE', '1.25', '-2', 'A6', '""',
    'A1', 'A2', 'A3', 'A4', 'A5', 'A7', '" D"', '"D "', '"DM"'];
  const cases = [
    ...units.map(unit => [`DATEDIF(45292,45657,${unit})`, "e", 36] as const),
    ['DATEDIF(45292,45657,"d")', "n", 365],
    ['DATEDIF(45292,45657,"D")', "n", 365],
    ['DATEDIF(45292,45657,"mD")', "n", 30],
    ['DATEDIF(45292,45657,1/0)', "e", 7],
    ['DATEDIF(45292,45657,NA())', "e", 42],
    ['DATEDIF("invalid",45657,"abc")', "e", 15],
    ['DATEDIF(45292,"invalid","abc")', "e", 15],
    ['DATEDIF(NA(),45657,"abc")', "e", 42],
    ['DATEDIF(45292,1/0,"abc")', "e", 7],
    ['DATEDIF(45657,45292,"D")', "e", 36],
    ['_xlfngnumeric.DATEDIF(45292,45657,"abc")', "e", 15]
  ] as const;
  const sheet = utils.aoa_to_sheet([[5], ["abc"], [true], [1.25], [-2], [], [""]]);
  for (const [row, [f]] of cases.entries()) sheet[`B${row + 1}`] = { t: "n", f };
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Dates");
  source.Workbook = { WBProps: { date1904 } };
  let book = await readXlsx(new Uint8Array(write(source, { type: "buffer", bookType: "xlsx" })), context);
  for (const cell of book.sheets[0]!.cells.filter(cell => cell.formula)) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes);
    expect(Boolean(saved.Workbook?.WBProps?.date1904)).toBe(date1904);
    for (const [row, [f, t, v]] of cases.entries()) expect(saved.Sheets.Dates![`B${row + 1}`], f).toMatchObject({ f, t, v });
    for (const address of ["A1", "A2", "A3", "A4", "A5", "A7"]) {
      const { t, v } = sheet[address]!;
      expect(saved.Sheets.Dates![address]).toMatchObject({ t, v });
    }
    expect(saved.Sheets.Dates!.A6).toBeUndefined();
    book = await readXlsx(bytes, context);
    expect(book.dateSystem).toBe(date1904 ? "1904" : "1900");
    for (const row of units.keys()) {
      const error = { kind: "error", value: "#NUM!" };
      expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1))
        .toMatchObject({ value: error, cachedResult: error, formulaDirty: false });
    }
  }
});
