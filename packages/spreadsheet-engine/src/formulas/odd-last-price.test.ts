import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function calculate(formula: string) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Finance", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
}

// Microsoft Macintosh Excel cache: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/1682.xlsx, COUPON_MONTH_END!B22.
it("prices a last coupon beginning at leap-year February month-end like Excel", () => {
  expect(calculate("=ODDLPRICE(DATE(2024,3,15),DATE(2024,8,30),DATE(2024,2,29),.05,.06,100,2,0)"))
    .toEqual({ kind: "number", value: expect.closeTo(99.56214263670627, 11) });
});

it.each([
  // [year, last-interest day, maturity day, basis, accrued, total, remaining, period]
  // Feb 29 -> Aug 29 is 179 US 30/360 days; maturity Aug 30 still has one quasi-coupon.
  [2024, 29, 28, 0, 15, 178, 163, 179],
  [2024, 29, 29, 0, 15, 179, 164, 179],
  [2024, 29, 30, 0, 15, 180, 164, 179],
  [2024, 29, 31, 0, 15, 180, 164, 179],
  [2024, 28, 28, 0, 17, 180, 163, 180],
  [2023, 28, 30, 0, 15, 180, 163, 178],
  // Actual bases count Feb 29 -> Aug 29 as 182 days, including actual/360 and actual/365.
  [2024, 29, 30, 1, 15, 183, 167, 182],
  [2024, 29, 30, 2, 15, 183, 167, 182],
  [2024, 29, 30, 3, 15, 183, 167, 182],
  [2024, 29, 30, 4, 16, 181, 164, 180]
])("uses odd-last fractions for %s-Feb-%s to Aug-%s, basis %s", (year, last, maturity, basis, accrued, total, remaining, period) => {
  // Explicit calendar counts using the odd-last schedule, cross-checked against
  // fsprojects/ExcelFinancialFunctions oddbonds.fs (oddLFunc).
  const expected = (100 + 2.5 * total / period) / (1 + .03 * remaining / period) - 2.5 * accrued / period;
  const args = `DATE(${year},3,15),DATE(${year},8,${maturity}),DATE(${year},2,${last}),.05`;
  expect(calculate(`=ODDLPRICE(${args},.06,100,2,${basis})`))
    .toEqual({ kind: "number", value: expect.closeTo(expected, 11) });
  expect(calculate(`=ODDLYIELD(${args},${expected},100,2,${basis})`))
    .toEqual({ kind: "number", value: expect.closeTo(.06, 11) });
});

// Independent Excel price/yield caches: the same IronCalc revision,
// FINANCIAL/PRICE_YIELD.xlsx, ODDLPRICE_ODDLYIELD!I2:J5 and I8:J11.
it.each([
  [2, 1, .075, .06, 121.51937811334447],
  [2, 2, .075, .0589, 122.36705839417525],
  [2, 3, .08, .0711, 116.47102012136368],
  [2, 4, .075, .02, 162.34027777777777],
  [1, 1, .075, .06, 121.52128858401393],
  [1, 2, .075, .0589, 122.36892856859281],
  [1, 3, .08, .0711, 116.47338382128387],
  [1, 4, .075, .02, 162.34027777777777]
])("matches Excel's long last coupon at frequency %s, basis %s", (frequency, basis, rate, yieldRate, price) => {
  expect(calculate(`=ODDLPRICE(43891,47543,43845,${rate},${yieldRate},120,${frequency},${basis})`))
    .toEqual({ kind: "number", value: expect.closeTo(price, 10) });
  expect(calculate(`=ODDLYIELD(43891,47543,43845,${rate},${price},120,${frequency},${basis})`))
    .toEqual({ kind: "number", value: expect.closeTo(yieldRate, 10) });
});

it("recalculates the Excel fixture after clearing its cached price", async () => {
  const input = await readFile(new URL("./fixtures/odd-last-month-end.xlsx", import.meta.url));
  const reference = read(input).Sheets.COUPON_MONTH_END!.B22!;
  expect(reference).toMatchObject({ t: "n", v: 99.56214263670627 });
  const book = await readXlsx(input, context);
  const cell = book.sheets[0]!.cells.find(cell => cell.row === 21 && cell.column === 1)!;
  const result = recalculateWorkbook({ ...book, sheets: [{ ...book.sheets[0]!,
    cells: [{ ...cell, value: { kind: "blank" } }]
  }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value)
    .toEqual({ kind: "number", value: expect.closeTo(reference.v as number, 11) });
  const bytes = await createXlsxWriter("2008")(result, [], context);
  expect(read(bytes).Sheets.COUPON_MONTH_END!.B22!.f).toBe(reference.f);
});

it("retains live formulas, input types, and numeric/error caches across XLSX export and reimport", async () => {
  const sheet = utils.aoa_to_sheet([
    [45366, 45534, 45351, .05, .06, 100, 2, 0, "bond", true]
  ]);
  sheet.A2 = { t: "n", f: "ODDLPRICE(A1,B1,C1,D1,E1,F1,G1,H1)" };
  sheet.B2 = { t: "n", f: "ODDLYIELD(A1,B1,C1,D1,A2,F1,G1,H1)" };
  sheet.C2 = { t: "n", f: "ODDLPRICE(A1,B1,C1,D1,E1,F1,G1,5)" };
  sheet["!ref"] = "A1:J2";
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Finance");
  const input = write(source, { type: "buffer", bookType: "xlsx" });
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(3);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const result = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(result, [], context);
  const after = read(bytes).Sheets.Finance!;
  for (const column of ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"]) {
    expect(after[`${column}1`]).toMatchObject({ t: sheet[`${column}1`]!.t, v: sheet[`${column}1`]!.v });
  }
  expect(after.A2).toMatchObject({ f: sheet.A2.f, t: "n", v: expect.closeTo(99.56214263670627, 11) });
  expect(after.B2).toMatchObject({ f: sheet.B2.f, t: "n", v: expect.closeTo(.06, 11) });
  expect(after.C2).toMatchObject({ f: sheet.C2.f, t: "e", v: 36 }); // #NUM!
  const imported = await readXlsx(bytes, context);
  for (const output of [imported, recalculateWorkbook(imported, context, true)]) {
    for (const cell of result.sheets[0]!.cells) {
      expect(output.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column))
        .toMatchObject({ value: cell.value, ...(cell.formula ? { formula: cell.formula } : {}) });
    }
  }
});
