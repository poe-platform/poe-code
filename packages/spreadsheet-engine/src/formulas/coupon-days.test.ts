import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel 16 references: IronCalc PR 1682, test_fn_coupon_dates.rs and
// xlsx/tests/calc_tests/FINANCIAL/1682.xlsx at cbb40012a4e3a69a989058ce0e24e17438668522.
it.each([
  ["COUPDAYSNC(DATE(2024,1,15),DATE(2026,8,30),2,0)", 45],
  ["COUPDAYBS(DATE(2024,1,15),DATE(2026,8,30),2,0)", 135],
  ["COUPDAYS(DATE(2024,1,15),DATE(2026,8,30),2,0)", 180],
  ["COUPDAYSNC(DATE(2024,1,15),DATE(2026,8,30),2,1)", 45],
  ["COUPDAYSNC(DATE(2024,1,15),DATE(2026,8,30),2,4)", 44],
  ["COUPDAYSNC(DATE(2024,1,10),DATE(2026,5,30),4,0)", 50],
  ["COUPDAYSNC(DATE(2024,1,10),DATE(2026,5,30),4,1)", 50],
  ["COUPDAYSNC(DATE(2024,1,10),DATE(2026,5,30),4,4)", 49],
  ["COUPDAYSNC(DATE(2024,8,29),DATE(2026,8,30),2,0)", 1],
  ["COUPDAYSNC(DATE(2024,8,30),DATE(2026,8,30),2,0)", 180],
  ["COUPDAYSNC(DATE(2023,1,15),DATE(2026,8,30),2,0)", 45],
  ["COUPDAYSNC(DATE(2024,4,1),DATE(2025,1,1),2,0)", 90],
  ["DAYS360(DATE(2024,1,15),DATE(2024,2,29))", 44]
] as const)("counts coupon days separately from generic date intervals in %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Finance", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expected });
});

it.each([
  ["DURATION(DATE(2024,1,15),DATE(2026,8,30),0.05,0.06,2,0)", 2.445002592587616],
  ["MDURATION(DATE(2024,1,15),DATE(2026,8,30),0.05,0.06,2,0)", 2.3737889248423456],
  ["DURATION(DATE(2024,1,15),DATE(2026,8,30),0.05,0.06,2,1)", 2.442953412259747],
  ["MDURATION(DATE(2024,1,15),DATE(2026,8,30),0.05,0.06,2,1)", 2.371799429378395],
  ["DURATION(DATE(2024,1,10),DATE(2026,5,30),0.05,0.06,4,0)", 2.2525192660094557],
  ["MDURATION(DATE(2024,1,10),DATE(2026,5,30),0.05,0.06,4,0)", 2.219230803950203],
  ["DURATION(DATE(2024,8,29),DATE(2026,8,30),0.05,0.06,2,0)", 1.8821396763820408],
  ["DURATION(DATE(2024,4,1),DATE(2025,1,1),0,0.1,2,0)", 0.75],
  ["MDURATION(DATE(2024,4,1),DATE(2025,1,1),0,0.1,2,0)", 0.75 / 1.05],
  ["PRICE(DATE(2024,1,15),DATE(2026,8,30),0.05,0.06,100,2,0)", 97.5973528255953],
  ["YIELD(DATE(2024,1,15),DATE(2026,8,30),0.05,97,100,2,0)", 0.06253937810734618, 9]
] as const)("uses the coupon remainder in %s", (formula, expected, precision: number = 12) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Finance", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expect.closeTo(expected, precision) });
});

it.each(["2006", "2008"] as const)("roundtrips live coupon formulas, inputs and error types in XLSX %s", async version => {
  const cases = [
    ["COUPDAYSNC(A1,A2,A5,A6)", 45],
    ["COUPDAYBS(A1,A2,A5,A6)", 135],
    ["COUPDAYS(A1,A2,A5,A6)", 180],
    ["DURATION(A1,A2,A3,A4,A5,A6)", 2.445002592587616],
    ["MDURATION(A1,A2,A3,A4,A5,A6)", 2.3737889248423456],
    ["PRICE(A1,A2,A3,A4,100,A5,A6)", 97.5973528255953],
    ["YIELD(A1,A2,A3,97,100,A5,A6)", 0.06253937810734618, 9],
    ["B1+B2-B3", 0],
    ["COUPDAYSNC(A1,A2,3,A6)", "#NUM!"],
    ["DURATION(A1,A2,A3,1/0,A5,A6)", "#DIV/0!"],
    ["MDURATION(A1,A2,A3,1/0,A5,A6)", "#DIV/0!"],
    ["B9+1", "#NUM!"]
  ] as const;
  // 45306 = 2024-01-15; 46264 = 2026-08-30.
  const sheet = utils.aoa_to_sheet([[45306], [46264], [0.05], [0.06], [2], [0], ["coupon inputs"], [true]]);
  cases.forEach(([f], row) => { sheet[`B${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Finance");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).every(cell => cell.value.kind === "blank")).toBe(true);
  for (let pass = 0; pass < 2; pass++) {
    const calculated = recalculateWorkbook(book, context, true);
    for (const [row, [, expected, precision = 12]] of cases.entries()) {
      expect(calculated.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)!.value).toEqual(
        typeof expected === "number" ? { kind: "number", value: expect.closeTo(expected, precision) }
          : { kind: "error", value: expected }
      );
    }
    const bytes = await createXlsxWriter(version)(calculated, [], context);
    const saved = read(bytes).Sheets.Finance!;
    for (const [row, [f, expected, precision = 12]] of cases.entries()) {
      expect(saved[`B${row + 1}`]).toMatchObject(typeof expected === "number"
        ? { f, t: "n", v: expect.closeTo(expected, precision) } : { f, t: "e", w: expected });
    }
    for (let row = 1; row <= 8; row++) {
      const { t, v } = sheet[`A${row}`]!;
      expect(saved[`A${row}`]).toMatchObject({ t, v });
    }
    book = await readXlsx(bytes, context);
  }
});
