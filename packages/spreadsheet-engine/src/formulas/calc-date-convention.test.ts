import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
// LibreOffice 24.8.8, @matbee/libreoffice-converter 2.7.2: ODS uses the
// continuous Gregorian calendar from 1899-12-30, including serials 0 and 60.
it("recalculates Calc date formulas without Excel's fictitious leap day", () => {
  const formulas = ["DAY(2)", "DAY(0)", "MONTH(0)", "YEAR(0)", "DAY(60)", "MONTH(60)",
    "DATE(1900,1,1)", "DATE(1900,2,29)", "WEEKNUM(2,21)", 'DATEVALUE("1900-01-01")', "SUM(2,3)"];
  const book: Workbook = { sheets: [{ id: "s", name: "Dates", cells: formulas.map((formula, column) => ({
    row: 0, column, formula, value: { kind: "number", value: 99 }, cachedResult: { kind: "number", value: 99 }
  })) }] };
  const result = recalculateWorkbook(book, context, { force: true, dialect: "calc" });
  expect(result.sheets[0]!.cells.map(cell => cell.value)).toEqual([1, 30, 12, 1899, 28, 2, 2, 61, 1, 2, 5].map(value => ({ kind: "number", value })));
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual(formulas.map(() => ({ kind: "number", value: 99 })));
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual([2, 0, 1, 1900, 29, 2, 1, 60, 1, 1, 5].map(value => ({ kind: "number", value })));
});

it("retains the 1904 epoch for Calc workbooks", () => {
  const book: Workbook = { dateSystem: "1904", sheets: [{ id: "s", name: "Dates", cells: [
    { row: 0, column: 0, formula: "DATE(1904,1,1)", value: { kind: "blank" } },
    { row: 0, column: 1, formula: "DAY(0)", value: { kind: "blank" } }
  ] }] };
  expect(recalculateWorkbook(book, context, { force: true, dialect: "calc" }).sheets[0]!.cells.map(cell => cell.value)).toEqual([0, 1].map(value => ({ kind: "number", value })));
});

it.each([
  ["ORG.OPENOFFICE.DAYSINMONTH(2)", 31], ["ORG.OPENOFFICE.DAYSINYEAR(DATE(2012,3,5))", 366],
  ["ORG.OPENOFFICE.ISLEAPYEAR(DATE(2013,5,6))", 0], ["ORG.OPENOFFICE.EASTERSUNDAY(2014)", 41749],
  ["ORG.OPENOFFICE.MONTHS(DATE(2014,1,15),DATE(2014,4,1),0)", 2],
  ["ORG.OPENOFFICE.MONTHS(DATE(2014,1,15),DATE(2014,4,1),1)", 3],
  ["ORG.OPENOFFICE.WEEKS(DATE(2014,1,15),DATE(2014,4,1),0)", 10],
  ["ORG.OPENOFFICE.WEEKS(DATE(2014,1,15),DATE(2014,4,1),1)", 11],
  ["ORG.OPENOFFICE.YEARS(DATE(2001,2,15),DATE(2003,1,15),0)", 1],
  ["ORG.OPENOFFICE.YEARS(DATE(2001,2,15),DATE(2003,1,15),1)", 2],
  ["ORG.OPENOFFICE.WEEKSINYEAR(DATE(2012,1,31))", 52],
  ['ISOWEEKNUM("1995-01-01",1)', 1], ['ISOWEEKNUM("1995-01-01",2)', 52],
  ['TEXT(2,"yyyy-mm-dd")', "1900-01-01"], ['TEXT(60,"yyyy-mm-dd")', "1900-02-28"], ['TEXT(-1,"yyyy-mm-dd")', "1899-12-29"],
  ['TEXT(DATE(1983,1,31),"###.##")', "30347"], ['SUM("2",3)', "#VALUE!"], ['SUM(-4,DAY(2))', -3]
])("calculates the recorded Calc expression %s", (formula, expected) => {
  const book: Workbook = { sheets: [{ id: "s", name: "Calc", cells: [
    { row: 0, column: 0, formula, value: { kind: "number", value: 99 }, cachedResult: { kind: "number", value: 99 } }
  ] }] };
  expect(recalculateWorkbook(book, context, { force: true, dialect: "calc" }).sheets[0]!.cells[0]!.value)
    .toEqual({ kind: typeof expected === "number" ? "number" : expected.startsWith("#") ? "error" : "string", value: expected });
});

for (const enabled of [false, true]) it(`retains Calc iterative caches and recalculates dependents (iteration=${enabled})`, () => {
  const book: Workbook = { iteration: { enabled, maximum: 17, tolerance: 0.002 }, sheets: [{ id: "s", name: "Calc", cells: [
    { row: 0, column: 0, formula: "(A1+1)/2", value: { kind: "number", value: 0 }, cachedResult: { kind: "number", value: 0 } },
    { row: 0, column: 1, formula: "A1+2", value: { kind: "number", value: 99 }, cachedResult: { kind: "number", value: 99 } }
  ] }] };
  expect(recalculateWorkbook(book, context, { force: true, dialect: "calc" }).sheets[0]!.cells.map(cell => cell.value))
    .toEqual([0, 2].map(value => ({ kind: "number", value })));
});

it("refreshes Calc formulas whose unused branch references their own cell", () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Calc", cells: [
    { row: 0, column: 0, formula: "IF(FALSE,A1,2)", value: { kind: "number", value: 99 }, cachedResult: { kind: "number", value: 99 } }
  ] }] };
  expect(recalculateWorkbook(book, context, { force: true, dialect: "calc" }).sheets[0]!.cells[0]!.value)
    .toEqual({ kind: "number", value: 2 });
});
