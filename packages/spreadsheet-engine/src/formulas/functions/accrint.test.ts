import { expect, it } from "vitest";
import { recalculateWorkbook } from "../evaluator.js";
import type { Workbook } from "@poe-code/spreadsheet-ast";

function calculate(formula: string, dateSystem: Workbook["dateSystem"] = "1900", operations = 10000) {
  return recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, {
    signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 10, sheets: 1, operations, workbookWork: 10000 }
  }, true).sheets[0]!.cells[0]!.value;
}

it.each(["1900", "1904"] as const)("uses coupon periods and the eighth argument in the %s date system", dateSystem => {
  const args = "DATE(2007,3,1),DATE(2008,8,31),DATE(2008,5,1),0.1,1000,2";
  for (const [suffix, expected] of [["", 116.94444444444446], [",0", 116.94444444444446],
    [",0,TRUE", 116.94444444444446], [",0,FALSE", 66.94444444444446],
    [",0,1", 116.94444444444446], [",0,0", 66.94444444444446]] as const) {
    expect(calculate(`ACCRINT(${args}${suffix})`, dateSystem)).toEqual({ kind: "number", value: expect.closeTo(expected, 10) });
  }
});

// Excel reference cases also exercised by the native spreadsheet editor.
it.each([
  ["39508,39691,39569,0.1,1000,2,0", 100 / 6],
  ["39508,39691,39569,0.1,1000,4", 16.94444444444444],
  ["DATE(2008,3,1),DATE(2008,9,1),DATE(2008,9,1),0.1,1000,2", 50],
  ["DATE(2017,1,1),DATE(2017,12,1),DATE(2017,4,1),0.33,3000,2,0,FALSE", 247.5],
  ["DATE(2017,1,1),DATE(2017,12,1),DATE(2017,4,1),0.33,3000,4,1", 241.1236263736264],
  ["DATE(2017,1,1),DATE(2017,12,1),DATE(2017,4,1),0.33,3000,4,2", 236.5],
  ["DATE(2017,1,1),DATE(2017,12,1),DATE(2017,4,1),0.33,3000,4,3", 240.04109589041096],
  ["DATE(2017,1,1),DATE(2017,12,1),DATE(2017,4,1),0.33,3000,4,4", 247.5],
  ["61,425,300,0.1,1000,2,2", 66.38888888888889]
])("matches Excel ACCRINT(%s)", (args, expected) => {
  expect(calculate(`ACCRINT(${args})`)).toEqual({ kind: "number", value: expect.closeTo(expected, 10) });
});

it.each([1, 2, 4])("handles settlement after the first coupon at frequency %s", frequency => {
  for (const [method, expected] of [["TRUE", 125], ["FALSE", 25 + 100 / frequency]] as const) {
    expect(calculate(`ACCRINT(DATE(2020,1,1),DATE(2021,1,1),DATE(2021,4,1),0.1,1000,${frequency},0,${method})`))
      .toEqual({ kind: "number", value: expect.closeTo(expected, 10) });
  }
});

it("bounds long coupon schedules with the calculation work budget", () => {
  expect(() => calculate("ACCRINT(400,2958465,2958464,0.1,1000,4)", "1900", 100))
    .toThrow(/limit/i);
});
