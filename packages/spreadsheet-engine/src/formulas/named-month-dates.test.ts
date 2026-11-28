import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000, workbookWork: 100000 }
};

it.each(["1900", "1904"] as const)("calculates English month-name dates in the %s calendar", dateSystem => {
  const offset = dateSystem === "1904" ? 1462 : 0;
  const cases = [
    ['DATEVALUE("28-Nov-2026")', 46354 - offset],
    ['DATEVALUE("Nov 28, 2026")', 46354 - offset],
    ['DATEVALUE("28 November 2026")', 46354 - offset],
    ['DATEVALUE("2026/nOv/28")', 46354 - offset],
    ['DATEVALUE("1-Mar-1900")', 61 - offset],
    ['DATEVALUE("29-Feb-2024")', 45351 - offset],
    ['DATEVALUE("28-Nov-2026 12:30:00")', 46354 - offset],
    ['TIMEVALUE("November 28, 2026 12:00:00")', 0.5],
    ['YEAR("1-Jan-29")', 2029], ['YEAR("1-Jan-30")', 1930],
    ['MONTH("28-Nov-2026")', 11], ['DAY("Nov 28, 2026")', 28],
    ['VALUE("Nov 28, 2026")', 46354 - offset],
    ['VALUE("1,234")', 1234], ['VALUE("12,34")', "#VALUE!"],
    ['NUMBERVALUE("28-Nov-2026")', "#VALUE!"],
    ...["31-Nov-2026", "29-Feb-2023", "28-Novemberx-2026", "28-Nove-2026",
      "0-Nov-2026", "28-Nov-2026 garbage", "Nov 28, 2026 25:00:00", "Nov 28, 2026 -1:00:00",
      "28--Nov-2026", "28-Nov-2026 2026-11-28 12:00:00"
    ].map(text => [`DATEVALUE("${text}")`, "#VALUE!"] as const)
  ] as const;
  const output = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Sheet1", cells:
    cases.map(([formula], row) => ({ row, column: 0, formula: `=${formula}`, value: { kind: "blank" as const } }))
  }] }, context, true);
  expect(output.sheets[0]!.cells.map(cell => cell.value)).toEqual(cases.map(([, value]) => ({
    kind: typeof value === "number" ? "number" : "error", value
  })));
});

it.each([
  ["January", 1], ["February", 2], ["March", 3], ["April", 4], ["May", 5], ["June", 6],
  ["July", 7], ["August", 8], ["September", 9], ["October", 10], ["November", 11], ["December", 12]
] as const)("recognizes full and abbreviated %s", (month, value) => {
  const output = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells:
    [month, month.slice(0, 3)].map((name, row) => ({
      row, column: 0, formula: `=MONTH("1-${name}-2026")`, value: { kind: "blank" as const }
    }))
  }] }, context, true);
  expect(output.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "number", value }, { kind: "number", value }
  ]);
});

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
