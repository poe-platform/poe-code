import { describe, expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";

describe("derivatives-functions", () => {
  const context: CapabilityContext = { signal: new AbortController().signal, environment: { env: {}, locale: "C", timezone: "UTC" }, limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 10, operations: 100, workbookWork: 100000 }, own() {} };
  function calculate(formula: string) { return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [{ row: 0, column: 0, formula, value: { kind: "blank" }, formulaDirty: true }] }] }, context).sheets[0]!.cells[0]!.value; }
  it.each(["OPT_BS", "OPT_BS_DELTA", "OPT_BS_THETA", "OPT_BS_RHO", "OPT_BS_CARRYCOST", "OPT_GARMAN_KOHLHAGEN", "OPT_FRENCH", "OPT_JUMP_DIFF", "OPT_EXEC", "OPT_BJER_STENS", "OPT_MILTERSEN_SCHWARTZ", "OPT_BAW_AMER", "OPT_FORWARD_START", "OPT_TIME_SWITCH", "OPT_ON_OPTIONS", "OPT_EXTENDIBLE_WRITER", "OPT_2_ASSET_CORRELATION", "OPT_SPREAD_APPROX", "OPT_FLOAT_STRK_LKBK", "OPT_FIXED_STRK_LKBK"])("validates option side in %s", name => {
    const count: Record<string, number> = { OPT_BS: 5, OPT_BS_DELTA: 5, OPT_BS_THETA: 5, OPT_BS_RHO: 5, OPT_BS_CARRYCOST: 5, OPT_GARMAN_KOHLHAGEN: 6, OPT_FRENCH: 7, OPT_JUMP_DIFF: 7, OPT_EXEC: 7, OPT_BJER_STENS: 6, OPT_MILTERSEN_SCHWARTZ: 13, OPT_BAW_AMER: 6, OPT_FORWARD_START: 7, OPT_TIME_SWITCH: 9, OPT_ON_OPTIONS: 8, OPT_EXTENDIBLE_WRITER: 8, OPT_2_ASSET_CORRELATION: 11, OPT_SPREAD_APPROX: 8, OPT_FLOAT_STRK_LKBK: 7, OPT_FIXED_STRK_LKBK: 8 };
    expect(calculate(`=${name}("invalid",${Array.from({ length: count[name]! }, () => "1").join(",")})`)).toEqual({ kind: "error", value: ["OPT_ON_OPTIONS", "OPT_FIXED_STRK_LKBK"].includes(name) ? "#VALUE!" : "#NUM!" });
  });
  it("matches put-call parity", () => {
    const result = calculate('=OPT_BS("c",120,100,1,0.05,0.2,0.05)-OPT_BS("p",120,100,1,0.05,0.2,0.05)');
    expect(result).toEqual({ kind: "number", value: expect.closeTo(120 - 100 * Math.exp(-.05), 10) });
  });
  it("rejects invalid binomial style", () => expect(calculate('=OPT_BINOMIAL("bad","c",10,100,100,1,.05,.2)')).toEqual({ kind: "error", value: "#NUM!" }));
});

describe("ddb", () => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }
  };

  it.each([
    [80000, 8000, 2, 3, [72000, 0]],
    [100, 10, 4, 8, [90, 0, 0, 0]],
    [100, 0, 4, 8, [100, 0, 0, 0]],
    [100, 10, 4, 4, [90, 0, 0, 0]],
    [100, 20, 4, 2, [50, 25, 5, 0]],
    [100, 0, 4, 2, [50, 25, 12.5, 6.25]],
    [100, 100, 2, 3, [0, 0]],
    [100, 110, 2, 3, [0, 0]]
  ] as const)("bounds DDB(%s,%s,%s,period,%s) across its schedule", (cost, salvage, life, factor, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Asset", cells: expected.map((_, row) => ({
      row, column: 0, formula: `=DDB(${cost},${salvage},${life},${row + 1},${factor})`,
      formulaDirty: true, value: { kind: "blank" as const }
    })) }] }, context);
    expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual(
      expected.map(value => ({ kind: "number", value: expect.closeTo(value, 10) }))
    );
  });
});

describe("disc-actual-actual", () => {
  it.each([
    // Excel cache: IronCalc FINANCIAL/DISC.xlsx, Sheet1!F16.
    ["DISC(46170,48728,12.5,123,1)", 0.1282764259425237],
    ["DISC(46170,48728,12.5,123,2)", (1 - 12.5 / 123) * 360 / 2558],
    ["DISC(46170,48728,12.5,123,3)", (1 - 12.5 / 123) * 365 / 2558],
    ["DISC(DATE(2023,3,1),DATE(2024,3,1),90,100,1)", .1],
    ["DISC(DATE(2023,12,31),DATE(2024,2,28),90,100,1)", .1 * 365 / 59],
    ["DISC(DATE(2023,12,31),DATE(2024,2,29),90,100,1)", .1 * 366 / 60],
    ["DISC(DATE(2024,3,1),DATE(2025,3,1),90,100,1)", .1],
    ["DISC(DATE(2024,2,29),DATE(2025,2,28),90,100,1)", .1 * 366 / 365],
    ["DISC(DATE(2024,3,1),DATE(2024,4,1),90,100,1)", .1 * 366 / 31],
    ["DISC(DATE(2023,3,1),DATE(2023,4,1),90,100,1)", .1 * 365 / 31],
    ["DISC(DATE(2023,1,1),DATE(2024,1,2),90,100,1)", .1 * 365.5 / 366],
    ["DISC(DATE(2099,3,1),DATE(2100,3,1),90,100,1)", .1],
    ["DISC(DATE(1999,3,1),DATE(2000,3,1),90,100,1)", .1],
    ["DISC(DATE(2024,1,1),DATE(2025,1,1),90,100)", .1],
    ["DISC(DATE(2024,1,1),DATE(2025,1,1),90,100,4)", .1],
    ["DISC(46170,46170,90,100,1)", "#NUM!"],
    ["DISC(48728,46170,90,100,1)", "#NUM!"],
    ["DISC(46170,48728,90,0,1)", "#NUM!"]
  ] as const)("annualizes %s using its day-count basis", (formula, expected) => {
    const book = recalculateWorkbook({ dateSystem: "1900", sheets: [{ id: "s", name: "Discount", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, {
      signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" }
    }, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
      ? { kind: "number", value: expect.closeTo(expected, 14) }
      : { kind: "error", value: expected });
  });
});

describe("xirr", () => {
  it.each([
    { name: "annual flows with a later first timestamp", values: [-1000000, 1100000], dates: [45658.75, 46023.25], expected: .1 },
    { name: "annual flows with an earlier first timestamp", values: [-1000000, 1100000], dates: [45658.25, 46023.75], expected: .1 },
    { name: "a timestamp before the first on the same day", values: [-100, -100, 220], dates: [45658.75, 45658.25, 46023.5], expected: .1 },
    { name: "valid unsorted dates", values: [-100, 121, 0], dates: [45658.75, 46388.25, 46023.5], expected: .1 },
    { name: "Excel-cached irregular flows", values: [-20, 9, 9, 9, 9, 9], dates: [23, 23.67, 123.69, 400.992, 500, 500], expected: 3.131423544883728 },
  ])("uses calendar days for $name", ({ values, dates, expected }) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      ...values.map((value, row) => ({ row, column: 0, value: { kind: "number" as const, value } })),
      ...dates.map((value, row) => ({ row, column: 1, value: { kind: "number" as const, value } })),
      ...dates.map((value, row) => ({ row, column: 2, value: { kind: "number" as const, value: Math.trunc(value) } })),
      { row: 0, column: 3, formula: `=XIRR(A1:A${values.length},B1:B${values.length})`, value: { kind: "blank" } },
      { row: 0, column: 4, formula: `=XIRR(A1:A${values.length},C1:C${values.length})`, value: { kind: "blank" } },
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 },
    }, true);
    const cells = book.sheets[0]!.cells;
    const fractional = cells.find(cell => cell.column === 3)!.value;
    const integer = cells.find(cell => cell.column === 4)!.value;
    expect(integer).toEqual({ kind: "number", value: expect.closeTo(expected, 8) });
    expect(fractional).toEqual(integer);
  });
});

describe("xnpv", () => {
  it.each([
    ["XNPV(.1,{-20;8;8;8;8;8},{-100;1;2;3;4;5})", "#NUM!"],
    ["XIRR({-20;8;8;8;8;8},{-100;1;2;3;4;5})", "#NUM!"],
    ["XNPV(.1,{-100;110},{-1;364})", "#NUM!"],
    ["XIRR({-100;110},{-1;364})", "#NUM!"],
    ["XNPV(.1,{-100;110},{0;-1})", "#NUM!"],
    ["XIRR({-100;110},{0;-1})", "#NUM!"],
    ["XNPV(.1,{-100;110},{0;365})", 0],
    ["XIRR({-100;110},{0;365})", .1],
    ["XNPV(.1,{-1000000;1100000},{45659;45658})", "#NUM!"],
    ["XNPV(.1,{-1000000;1100000},{45659.25;45658.75})", "#NUM!"],
    ["ROUND(XNPV(.1,{-1000000;1100000},{45658.75;46023.25}),2)", 0],
    ["ROUND(XNPV(.1,{-1000000;1100000},{45658.25;46023.75}),2)", 0],
    ["XNPV(.1,{-100;110},{45658.75;45658.25})", 10],
    ["XNPV(.1,{-100;110;10},{45658;46023;45659})", 10 / 1.1 ** (1 / 365)],
    ["XNPV(.1,{-100;110},{45658;46023})", 0],
    ["XIRR({-100;110},{45658;46023})", .1],
    ["XIRR({-100;110},{45659;45658})", "#VALUE!"],
    ["XIRR({-100;110},{45659.25;45658.75})", "#VALUE!"]
  ] as const)("uses calendar dates for %s", (formula, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "number", value: 999 } }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
      ? { kind: "number", value: expect.closeTo(expected, 8) }
      : { kind: "error", value: expected });
  });
});
