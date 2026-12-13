import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { describe, expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";
import { serialDate } from "./functions/dates.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Saved Excel evidence: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/DATE_AND_TIME/DATE_around_1900.xlsx, Sheet1!A16:
// WORKDAY(61,-1) caches numeric 60. Other 1900 expectations follow Excel's
// serial calendar; 1904 controls follow the Gregorian calendar.
describe.each(["1900", "1904"] as const)("WORKDAY serial calendar in %s XLSX", dateSystem => {
  it("round-trips live formulas, numeric date caches and dependent values", async () => {
    const cases = [
      [61, -1, undefined, 60], [61, -2, undefined, 59],
      [61, -3, undefined, dateSystem === "1900" ? 58 : 56],
      [59, 1, undefined, 60], [60, 1, undefined, 61], [60, -1, undefined, 59],
      [60, 0, undefined, 60], [61, 0, undefined, 61], [61, 1, undefined, 62],
      [62, 1, undefined, dateSystem === "1900" ? 65 : 63],
      [65, -1, undefined, dateSystem === "1900" ? 62 : 63],
      [45351, 1, undefined, 45352],
      [59, 1, 60, 61], [61, -1, 60, 59], [60, 1, 61, 62], [60, 0, 60, 60],
      [63, 1, undefined, dateSystem === "1900" ? 65 : 66],
      [64, -1, undefined, dateSystem === "1900" ? 62 : 63]
    ] as const;
    const sheet = utils.aoa_to_sheet(cases.map(([start, days, holiday]) => [start, days, holiday]));
    cases.forEach(([,, holiday], row) => {
      sheet[`D${row + 1}`] = { t: "n", f: `WORKDAY(A${row + 1},B${row + 1}${holiday === undefined ? "" : `,C${row + 1}`})`, z: "yyyy-mm-dd" };
      sheet[`E${row + 1}`] = { t: "n", f: `D${row + 1}+1` };
    });
    sheet["!ref"] = `A1:E${cases.length}`;
    const source = utils.book_new();
    source.Workbook = { WBProps: { date1904: dateSystem === "1904" } };
    utils.book_append_sheet(source, sheet, "Checks");
    const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
    expect(book.sheets[0]!.cells.filter(cell => cell.formula).every(cell => cell.value.kind === "blank")).toBe(true);
    const calculated = recalculateWorkbook(book, context, true);
    for (const [row, [,,, expected]] of cases.entries()) {
      for (const column of [3, 4]) {
        expect(calculated.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column), `row ${row + 1}, column ${column}`)
          .toMatchObject({ value: { kind: "number", value: expected + column - 3 },
            cachedResult: { kind: "number", value: expected + column - 3 }, formulaDirty: false });
      }
    }
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    // Keep raw serial values: Gregorian Date conversion would collapse serial 60.
    const saved = read(bytes, { cellDates: false }).Sheets.Checks!;
    cases.forEach(([,,, expected], row) => {
      expect(saved[`D${row + 1}`]).toMatchObject({ t: "n", v: expected, f: sheet[`D${row + 1}`]!.f });
      expect(saved[`E${row + 1}`]).toMatchObject({ t: "n", v: expected + 1, f: `D${row + 1}+1` });
    });
    const reopened = await readXlsx(bytes, context);
    expect(reopened.dateSystem).toBe(dateSystem);
    expect(recalculateWorkbook(reopened, context, true).sheets[0]!.cells.map(cell => cell.value))
      .toEqual(reopened.sheets[0]!.cells.map(cell => cell.value));
  });
});

it.each([
  ["WORKDAY.INTL(61,-1)", 60], ["WORKDAY.INTL(60,1)", 61],
  ["WORKDAY.INTL(59,1,1,{60;60})", 61],
  ['WORKDAY.INTL(59,1,"0010000")', 61], // The phantom Wednesday is a weekend.
  ['WORKDAY.INTL(60,0,"1111111")', 60],
  ['WORKDAY.INTL(60,1,"1111111")', "#VALUE!"],
  ["EXCEL.WORKDAY(2958465,1)", "#NUM!"],
  ["EXCEL.WORKDAY(0,-1)", "#NUM!"],
  ["WORKDAY(61,-1)", 59], ["WORKDAY(59,1)", 61],
  ["WORKDAY(60,1)", "#VALUE!"], ["WORKDAY(61,-1,{60})", "#VALUE!"]
] as const)("preserves calendar-specific behavior for %s", (formula, expected) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expected } : { kind: "error", value: expected });
});

it("keeps the phantom day out of Gregorian date conversion", () => {
  expect(serialDate(60, { book: { dateSystem: "1900", sheets: [] } })).toBeUndefined();
});

it("charges WORKDAY iteration to the workbook budget and honors cancellation", () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: "=EXCEL.WORKDAY(60,1000)", value: { kind: "blank" } }
  ] }] };
  expect(() => recalculateWorkbook(book, { ...context, limits: { ...context.limits, workbookWork: 100 } }, true))
    .toThrow("ssconvert workbook work limit exceeded");
  const controller = new AbortController(), reason = new Error("cancel workday");
  expect(() => recalculateWorkbook(book, { ...context, signal: controller.signal }, true, undefined, undefined,
    () => controller.abort(reason))).toThrow(reason);
});
