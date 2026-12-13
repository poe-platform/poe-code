import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";
import { serialDate } from "./functions/dates.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Saved Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/DATE_AND_TIME/DATE_around_1900.xlsx, Sheet1!A2:
// DAYS360(60,61) caches numeric 1. Additional phantom/reversed expectations
// follow that revision's base/src/functions/date_and_time.rs days360_us/eu:
// US promotes the starting February end to 30, leaving an ending 29 intact;
// European leaves both 29s intact. Thus US reverse is -2 (not -1), and EU
// forward/reverse are 2/-2. These additional cases are not saved Excel caches.
// The 1904 calendar maps 59/60/61 to February 29 / March 1 / March 2.
const cases = [
  [60, 61, "", 1, 1], [61, 60, "", -2, -1], [60, 60, "", -1, 0],
  [60, 61, ",TRUE", 2, 1], [61, 60, ",TRUE", -2, -1], [60, 60, ",TRUE", 0, 0],
  [59, 60, ",TRUE", 1, 2], [60, 59, ",TRUE", -1, -2],
  [60.5, 61.5, ",FALSE", 1, 1], [61.5, 60.5, ",FALSE", -2, -1],
  [60, 61, ",0.5", 2, 1], [61, 60, ",-1", -2, -1],
  // Preserve the existing numeric method 2: promote both February ends.
  [60, 61, ",2", 1, 1], [61, 60, ",2", -1, -1], [60, 60, ",2", 0, 0],
  [60, 91, "", 30, 30], [91, 60, "", -31, -30],
  [60, 91, ",TRUE", 31, 30], [91, 60, ",TRUE", -31, -30],
  [60, 61, ',"TRUE"', 2, 1],
  [61, 61, "", 0, 0], [59, 61, "", 1, 2]
] as const;

it.each(["1900", "1904"] as const)("retains DAYS360 inputs, formulas and typed caches in %s XLSX", async dateSystem => {
  const sheet = utils.aoa_to_sheet(cases.map(([start, end]) => [start, end]));
  cases.forEach(([, , method], row) => {
    sheet[`C${row + 1}`] = { t: "n", f: `DAYS360(A${row + 1},B${row + 1}${method})` };
    sheet[`D${row + 1}`] = { t: "n", f: `IFERROR(C${row + 1}&"|ok","caught")` };
  });
  const controls = [
    ["DAYS360(60,61)", 1],
    ["DAYS360(DATE(2024,1,1),DATE(2024,2,1))", 30],
    ["DAYS360(DATE(2024,1,1),DATE(2024,2,1),TRUE)", 30]
  ] as const;
  controls.forEach(([f], row) => { sheet[`F${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:F${cases.length}`;
  const source = utils.book_new();
  source.Workbook = { WBProps: { date1904: dateSystem === "1904" } };
  utils.book_append_sheet(source, sheet, "Checks");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).every(cell => cell.value.kind === "blank")).toBe(true);
  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const output = read(bytes, { cellDates: false });
  expect(Boolean(output.Workbook?.WBProps?.date1904)).toBe(dateSystem === "1904");
  const saved = output.Sheets.Checks!;
  cases.forEach(([start, end, , windows, mac], row) => {
    const value = dateSystem === "1900" ? windows : mac;
    expect(calculated.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 2))
      .toMatchObject({ value: { kind: "number", value }, cachedResult: { kind: "number", value }, formulaDirty: false });
    expect(saved[`A${row + 1}`]).toMatchObject({ t: "n", v: start });
    expect(saved[`B${row + 1}`]).toMatchObject({ t: "n", v: end });
    expect(saved[`C${row + 1}`]).toMatchObject({ t: "n", v: value, f: sheet[`C${row + 1}`]!.f });
    expect(saved[`D${row + 1}`]).toMatchObject({ t: "s", v: `${value}|ok`, f: sheet[`D${row + 1}`]!.f });
  });
  controls.forEach(([f, value], row) => expect(saved[`F${row + 1}`]).toMatchObject({ t: "n", v: value, f }));
  const reopened = await readXlsx(bytes, context);
  expect(recalculateWorkbook(reopened, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(reopened.sheets[0]!.cells.map(cell => cell.value));
});

it("preserves native DAYS360 and Gregorian date conversion", async () => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Native", cells: [
    { row: 0, column: 0, formula: "=DAYS360(60,61)", value: { kind: "blank" } },
    { row: 1, column: 0, formula: "=DAYS360(61,60,TRUE)", value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "error", value: "#VALUE!" }, { kind: "error", value: "#VALUE!" }
  ]);
  const reopened = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  expect(recalculateWorkbook(reopened, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(book.sheets[0]!.cells.map(cell => cell.value));
  expect(serialDate(60, { book: { dateSystem: "1900", sheets: [] } })).toBeUndefined();
});


it.each([
  ['60,61,"1"', "#VALUE!"], ['60,61,"0"', "#VALUE!"],
  ["60,61,NA()", "#N/A"], ["60,1/0", "#DIV/0!"],
  ["-1,60", "#NUM!"], ["60,-1", "#NUM!"],
  ["2958466,60", "#NUM!"], ["60,2958466", "#NUM!"]
])("preserves Excel DAYS360 validation for %s", (args, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=EXCEL.DAYS360(${args})`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value });
});
