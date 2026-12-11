import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
};

it.each([
  ['DATEVALUE("29-Feb-1900")', 60],
  ['DATEVALUE("2/29/1900")', 60],
  ['DATEVALUE("1900-02-29")', 60],
  ['DATEVALUE("February 29, 1900")', 60],
  ['DATEVALUE("29-Feb-1900 12:30:00")', 60],
  ['DATEVALUE("2/28/1900")', 59],
  ['DATEVALUE("3/1/1900")', 61],
  ['DATEVALUE("2/29/2000")', 36585],
  ['VALUE("2/29/1900 12:00:00")', 60.5],
  ['TIMEVALUE("29-Feb-1900 12:00:00")', 0.5],
  ...["30-Feb-1900", "2/30/1900", "29-Feb-1901", "2/29/2100", "31-Apr-1900",
    "2/29/1900 garbage", "29-Feb-1900 25:00:00", "2/29/1900 -1:00:00"
  ].map(text => [`DATEVALUE("${text}")`, "#VALUE!"] as const),
  ["DATEVALUE(60)", "#VALUE!"],
  ["DATEVALUE(TRUE)", "#VALUE!"],
  ["DATEVALUE(FALSE)", "#VALUE!"]
] as const)("evaluates %s in Excel's 1900 calendar", (formula, value) => {
  const output = recalculateWorkbook({ dateSystem: "1900", sheets: [{ id: "s", name: "Dates", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(output.sheets[0]!.cells[0]!.value).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
});

it.each(["29-Feb-1900", "2/29/1900"])("rejects the fictitious %s in the 1904 calendar", text => {
  const output = recalculateWorkbook({ dateSystem: "1904", sheets: [{ id: "s", name: "Dates", cells: [
    { row: 0, column: 0, formula: `=DATEVALUE("${text}")`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(output.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#VALUE!" });
});
