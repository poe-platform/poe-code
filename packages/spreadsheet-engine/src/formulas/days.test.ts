import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function calculate(formula: string, dateSystem: "1900" | "1904" = "1900") {
  return recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Days", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
}

// Excel caches: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/DATE_AND_TIME/DAYS_DAYS360.xlsx, Sheet1!C64:C69.
// Both zero-to-modern-date pairs cross serial 60, which Excel counts as a day.
it.each([
  ["=DAYS(B1,45658)", -45658], ["=DAYS(45667,B1)", 45667],
  ["=DAYS(,45658)", -45658], ["=DAYS(45667,)", 45667],
  ["=DAYS(0,45658)", -45658], ["=DAYS(45667,0)", 45667],
  ["=DAYS(B1,C1)", 0], ["=DAYS(,)", 0],
  ["=DAYS(61,59)", 2], ["=DAYS(59,61)", -2],
  ["=DAYS(60,59)", 1], ["=DAYS(61,60)", 1], ["=DAYS(60,60)", 0],
  ["=DAYS(45659,45658)", 1]
] as const)("counts serial days in %s", (formula, value) => {
  for (const dateSystem of ["1900", "1904"] as const) {
    expect(calculate(formula, dateSystem)).toEqual({ kind: "number", value });
  }
});

it("counts the fictitious leap day between Gregorian dates", () => {
  const formula = "=DAYS(DATE(1900,3,1),DATE(1900,2,28))";
  expect(calculate(formula)).toEqual({ kind: "number", value: 2 });
});

// Sheet1!C61:C62,C77:C82: discard each time fraction before subtracting.
it.each([
  ["=DAYS(45658.9999,45658.0001)", 0], ["=DAYS(45659.4,45658.6)", 1],
  ["=DAYS(45658.9999999,45658.0000001)", 0],
  ["=DAYS(45659.0000001,45658.9999999)", 1],
  ["=DAYS(45659.5,45658.5)", 1], ["=DAYS(45659.5,45658.4999999)", 1],
  ["=DAYS(45658.5,45659.5)", -1], ["=DAYS(45658,45658.9999999)", 0],
  ["=DAYS(61.0000001,59.9999999)", 2], ["=DAYS(60.9999999,59.9999999)", 1]
] as const)("truncates fractional dates in %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "number", value });
});

it.each([
  ['=DAYS("invalid",60)', "#VALUE!"], ['=DAYS(60,"invalid")', "#VALUE!"],
  ["=DAYS(1e100,0)", "#NUM!"], ["=DAYS(0,-1e100)", "#NUM!"],
  ["=DAYS(2147483647,60)", "#NUM!"], ["=DAYS(60,-2147483649)", "#NUM!"],
  ["=DAYS(#DIV/0!,60)", "#DIV/0!"], ["=DAYS(60,#N/A)", "#N/A"]
])("preserves validation in %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "error", value });
});

it.each([
  ['=DATEDIF(59,61,"d")', 1], ["=DAYS360(59,61)", 1],
  ["=DAYS360(0,45658)", 45001], ["=DAYS360(45667,0)", -45010]
] as const)("preserves Gregorian calculations in %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "number", value });
});

it("saves corrected XLSX caches while preserving blank inputs, formulas, and the modern-date control", async () => {
  const input = await readFile(new URL("./fixtures/days-blank-arguments.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.Days!;
  const after = read(bytes, { sheetStubs: true }).Sheets.Days!;
  for (const [index, value] of [-45658, 45667, -45658, 45667, 1].entries()) {
    const row = index + 2;
    expect(after[`C${row}`]).toMatchObject({ t: "n", v: value, f: before[`C${row}`]!.f });
    for (const column of ["A", "B"]) {
      expect(after[`${column}${row}`]?.t).toBe(before[`${column}${row}`]?.t);
      expect(after[`${column}${row}`]?.v).toBe(before[`${column}${row}`]?.v);
    }
  }
});
