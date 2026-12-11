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

function calculate(formula: string): number {
  const value = recalculateWorkbook({ sheets: [{ id: "s", name: "Finance", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
  expect(value.kind).toBe("number");
  if (value.kind !== "number") throw new Error("Expected a numeric price");
  return value.value;
}

// Microsoft Excel caches from IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/FINANCIAL/PRICE_YIELD.xlsx, ODDFPRICE_ODDFYIELD.
it.each([
  [1, 2, .075, .067, 10, 58.529646313946714], // J35
  [1, 2, .075, .067, 30, 68.97671930272688], // J36
  [1, 2, .075, .067, 120, 115.98854775223758], // J3
  [1, 2, .075, .067, 300, 210.01220465125897], // J39
  [1, 1, .075, .05, 120, 131.53771558659531], // J2
  [1, 3, .08, .06, 120, 125.83100063105158], // J4
  [1, 4, .075, .03, 120, 153.2398784420665], // J5
  [2, 1, .075, .05, 120, 131.55696869340122], // J8
  [2, 2, .075, .067, 120, 115.84574814124899], // J9
  [2, 3, .08, .06, 120, 125.74920319203889], // J10
  [2, 4, .075, .03, 120, 153.39613008333555] // J11
])("matches Excel at frequency %s, basis %s, rate %s, yield %s, redemption %s", (frequency, basis, rate, yieldRate, redemption, expected) => {
  expect(calculate(`=ODDFPRICE(43891,47543,43845,44256,${rate},${yieldRate},${redemption},${frequency},${basis})`))
    .toBeCloseTo(expected, 8);
  expect(calculate(`=ODDFYIELD(43891,47543,43845,44256,${rate},${expected},${redemption},${frequency},${basis})`))
    .toBeCloseTo(yieldRate, 8);
});

it.each([
  [1, "DATE(2030,3,1)", "DATE(2020,3,1)", "DATE(2021,3,1)", 9 + 365 / 360],
  [2, "DATE(2030,3,1)", "DATE(2020,3,1)", "DATE(2021,3,1)", 18 + 1 + 184 / 180],
  [1, "DATE(2024,2,29)", "DATE(2020,2,29)", "DATE(2021,2,28)", 3 + 365 / 360],
  [1, "DATE(2021,3,1)", "DATE(2020,3,1)", "DATE(2021,3,1)", 365 / 360]
])("discounts redemption over scheduled coupons: frequency %s, maturity %s", (frequency, maturity, settlement, first, exponent) => {
  const price = (redemption: number) => calculate(`=ODDFPRICE(${settlement},${maturity},DATE(2020,1,15),${first},.075,.067,${redemption},${frequency},2)`);
  expect(price(120) - price(10)).toBeCloseTo(110 / (1 + .067 / frequency) ** exponent, 10);
});

it.each([0, 1, 2, 3, 4])("preserves short first coupons with basis %s", basis => {
  // Jan 15 issue, Feb 1 settlement, Mar 1 first coupon, then two annual coupons.
  const days = basis === 1 || basis === 3 ? 365 : 360;
  const accrued = basis === 0 || basis === 4 ? 16 : 17;
  const remaining = basis === 0 || basis === 4 ? 30 : 28;
  const firstDays = accrued + remaining;
  const expected = (120 / 1.067 ** 2 + 7.5 * (firstDays / days + 1 / 1.067 + 1 / 1.067 ** 2))
    / 1.067 ** (remaining / days) - 7.5 * accrued / days;
  expect(calculate(`=ODDFPRICE(DATE(2021,2,1),DATE(2023,3,1),DATE(2021,1,15),DATE(2021,3,1),.075,.067,120,1,${basis})`))
    .toBeCloseTo(expected, 10);
});

it("saves corrected XLSX caches while retaining formulas and inputs", async () => {
  const input = await readFile(new URL("./fixtures/odd-first-price.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(5);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.OddFirst!;
  const after = read(bytes).Sheets.OddFirst!;
  const expected = [58.529646313946714, 68.97671930272688, 115.98854775223758, 210.01220465125897, 125.83100063105158];
  for (let row = 2; row <= 6; row++) {
    for (const column of ["A", "B", "C", "D", "E", "F", "G", "H", "I"]) {
      expect(after[`${column}${row}`]).toMatchObject({
        t: before[`${column}${row}`]!.t, v: before[`${column}${row}`]!.v
      });
    }
    expect(after[`J${row}`]).toMatchObject({
      f: before[`J${row}`]!.f, t: "n", v: expect.closeTo(expected[row - 2]!, 8)
    });
  }
});
