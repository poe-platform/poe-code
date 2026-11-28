import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each(["1900", "1904"] as const)("parses English month names in the %s calendar", dateSystem => {
  const cases: [string, number | string][] = [
    ...["28-Nov-2026", "Nov 28, 2026", "28 November 2026", "NOVEMBER/28/2026", "2026-Nov-28"].map(
      text => [`DATEVALUE("${text}")`, dateSystem === "1900" ? 46354 : 44892] as [string, number]),
    ['DATEVALUE("1-Mar-1900")', dateSystem === "1900" ? 61 : -1401],
    ['DATEVALUE("29-Feb-2024")', dateSystem === "1900" ? 45351 : 43889],
    ['MONTH("28-Nov-2026")', 11], ['YEAR("Nov 28, 29")', 2029],
    ['YEAR("Nov 28, 30")', 1930], ['HOUR("28-Nov-2026 13:30:00")', 13],
    ...["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map(
      (month, index) => [`MONTH("1-${month}-2026")`, index + 1] as [string, number]),
    ['VALUE("1,25")', "#VALUE!"], ['VALUE("1,25,2026")', "#VALUE!"],
    ['NUMBERVALUE("Nov 28, 2026")', "#VALUE!"], ['VALUE("1,250")', 1250],
    ...["29-Feb-2026", "31-Apr-2026", "28-Nove-2026", "28-Nov-2026 garbage", "Nov 28", "28-Nov-2026 25:00:00"].map(
      text => [`DATEVALUE("${text}")`, "#VALUE!"] as [string, string]),
  ];
  const result = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "S", cells: cases.map(([formula], row) => ({
    row, column: 0, formula: `=${formula}`, value: { kind: "blank" as const }
  })) }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(result.sheets[0]!.cells.map(cell => cell.value)).toEqual(cases.map(([, value]) => ({
    kind: typeof value === "number" ? "number" : "error", value
  })));
});
