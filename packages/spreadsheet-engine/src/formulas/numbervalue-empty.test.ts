import { describe, expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

describe("numbervalue-empty", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
  };

  it.each([
    ['NUMBERVALUE("")', 0],
    ['NUMBERVALUE(" ")', 0],
    ['NUMBERVALUE("   ")', 0],
    ['NUMBERVALUE(CHAR(9)&" "&CHAR(9))', 0],
    ['NUMBERVALUE("",",",".")', 0],
    ['NUMBERVALUE(" ","."," ")', 0],
    ['NUMBERVALUE("123.50")', 123.5],
    ['NUMBERVALUE("0")', 0],
    ['NUMBERVALUE(0)', 0],
    ['NUMBERVALUE(123.5)', 123.5],
    ['NUMBERVALUE("abc")', "#VALUE!"],
    ['NUMBERVALUE("+")', "#VALUE!"],
    ['NUMBERVALUE(".")', "#VALUE!"],
    ['NUMBERVALUE(",")', "#VALUE!"],
    ['NUMBERVALUE("1.5.5")', "#VALUE!"],
    ['NUMBERVALUE("",".",".")', "#VALUE!"],
    ['NUMBERVALUE(" ","",",")', "#VALUE!"],
    ['NUMBERVALUE("",".","")', "#VALUE!"],
    ['NUMBERVALUE("","..",",")', 0],
    ['NUMBERVALUE(1/0)', "#DIV/0!"]
  ] as const)("evaluates %s without treating malformed text as empty", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Data", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({
      kind: typeof expected === "number" ? "number" : "error", value: expected
    });
  });

  it("returns numeric zero for absent, blank, empty-text and whitespace cell references", () => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Data", cells: [
      { row: 1, column: 0, value: { kind: "blank" } },
      { row: 2, column: 0, value: { kind: "string", value: "" } },
      { row: 3, column: 0, value: { kind: "string", value: " \t " } },
      { row: 4, column: 0, formula: '=IF(TRUE,"","unused")', value: { kind: "blank" } },
      ...[0, 1, 2, 3, 4].map(row => ({
        row, column: 1, formula: `=NUMBERVALUE(A${row + 1})`, value: { kind: "blank" as const }
      })),
      { row: 0, column: 2, formula: '=ISNUMBER(B1)', value: { kind: "blank" } },
      { row: 1, column: 2, formula: '=COUNT(B1:B5)', value: { kind: "blank" } },
      { row: 2, column: 2, formula: '=NUMBERVALUE(A1,".",".")', value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value))
      .toEqual(Array.from({ length: 5 }, () => ({ kind: "number", value: 0 })));
    expect(result.sheets[0]!.cells.filter(cell => cell.column === 2).map(cell => cell.value)).toEqual([
      { kind: "boolean", value: true },
      { kind: "number", value: 5 },
      { kind: "error", value: "#VALUE!" }
    ]);
  });
});

describe("numbervalue-grouping", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
  };

  it.each([
    ['NUMBERVALUE("1,00,000.50",".",",")', 100000.5],
    ['NUMBERVALUE("1,0,0.5")', 100.5],
    ['NUMBERVALUE("1,234.50")', 1234.5],
    ['NUMBERVALUE("1234.50")', 1234.5],
    ['NUMBERVALUE(",1,,0,0,.5")', 100.5],
    ['NUMBERVALUE("-1,00,000.50")', -100000.5],
    ['NUMBERVALUE("1,2,5%")', 1.25],
    ['NUMBERVALUE("1,0,0.5e2")', 10050],
    ['NUMBERVALUE("1.00.000,50",",",".")', 100000.5],
    ['NUMBERVALUE("1.0.0,5",",",".")', 100.5],
    ['NUMBERVALUE("1😀0😀0٫5","٫","😀")', 100.5],
    ['NUMBERVALUE("1, 0, 0 . 5")', 100.5],
    ['NUMBERVALUE("1.23,45")', "#VALUE!"],
    ['NUMBERVALUE("1,23.45",",",".")', "#VALUE!"],
    ['NUMBERVALUE("1,0,0.5,")', "#VALUE!"],
    ['NUMBERVALUE("1,0,0.5.5")', "#VALUE!"],
    ['NUMBERVALUE("1.0.0,5,5",",",".")', "#VALUE!"],
    ['NUMBERVALUE("1.5.5")', "#VALUE!"],
    ['VALUE("1,00,000.50")', "#VALUE!"],
    ['VALUE("1,0,0.5")', "#VALUE!"],
    ['VALUE("1,234.50")', 1234.5]
  ] as const)("handles grouping in %s", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({
      kind: typeof expected === "number" ? "number" : "error", value: expected
    });
  });
});

describe("numbervalue-line-feed", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
  };

  // Excel caches 3000 for NUMBERVALUE!D6 in IronCalc's TEXT/NUMBERVALUE.xlsx:
  // https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/TEXT/NUMBERVALUE.xlsx
  it.each([
    ['NUMBERVALUE("3\n000")', 3000],
    ['NUMBERVALUE("3"&CHAR(10)&"000")', 3000],
    ['NUMBERVALUE("3 000")', 3000],
    ['NUMBERVALUE("3\t000")', 3000],
    ['NUMBERVALUE("3000")', 3000],
    ['NUMBERVALUE("3x\n000")', "#VALUE!"],
    ['NUMBERVALUE("1.5\n.5")', "#VALUE!"]
  ] as const)("handles line feeds in %s", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Deposits", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({
      kind: typeof expected === "number" ? "number" : "error", value: expected
    });
  });

  it.each(["3\n000", "3x000"])("recalculates a deposit total from literal text %j", text => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Deposits", cells: [
      { row: 1, column: 0, value: { kind: "string", value: text } },
      { row: 1, column: 1, formula: "=NUMBERVALUE(A2)", value: { kind: "blank" } },
      { row: 1, column: 2, formula: "=10000+IFERROR(B2,0)", value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells.map(cell => cell.value)).toEqual([
      { kind: "string", value: text },
      text === "3\n000" ? { kind: "number", value: 3000 } : { kind: "error", value: "#VALUE!" },
      { kind: "number", value: text === "3\n000" ? 13000 : 10000 }
    ]);
  });
});

describe("numbervalue-percent", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
  };

  it.each([
    ['NUMBERVALUE("9%")', 0.09],
    ['NUMBERVALUE("9%%")', 0.0009],
    ['NUMBERVALUE("9%%%")', 0.000009],
    ['NUMBERVALUE("-9%%")', -0.0009],
    ['NUMBERVALUE("0.5%")', 0.005],
    ['NUMBERVALUE("%")', 0],
    ['NUMBERVALUE("%%")', 0],
    ['NUMBERVALUE(" 9% ")', 0.09],
    ['NUMBERVALUE(" 9 % % ")', 0.0009],
    ['NUMBERVALUE("1.234,5%%",",",".")', 0.12345],
    ['NUMBERVALUE("9%0")', "#VALUE!"],
    ['NUMBERVALUE("9%0%")', "#VALUE!"],
    ['NUMBERVALUE("%9")', "#VALUE!"],
    ['NUMBERVALUE("9%%x")', "#VALUE!"],
    ['NUMBERVALUE("+%%")', "#VALUE!"],
    ['NUMBERVALUE("TRUE%%")', "#VALUE!"],
    ['VALUE("9%")', 0.09],
    ['VALUE("9%%")', "#VALUE!"],
    ['VALUE("%")', "#VALUE!"]
  ] as const)("evaluates percent signs in %s", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, context, true);
    const value = result.sheets[0]!.cells[0]!.value;
    if (typeof expected === "number") {
      expect(value.kind).toBe("number");
      if (value.kind === "number") expect(value.value).toBeCloseTo(expected, 12);
    } else expect(value).toEqual({ kind: "error", value: expected });
  });
});

describe("numbervalue-separators", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
  };

  it.each([
    ['NUMBERVALUE("1.234,5",",;",".;")', 1234.5],
    ['NUMBERVALUE("1,234.5",".decimal",",group")', 1234.5],
    ['NUMBERVALUE("1.234,5",",",".")', 1234.5],
    ['NUMBERVALUE("1,234.5",".",",")', 1234.5],
    ['NUMBERVALUE("1,234.5",".decimal")', 1234.5],
    ['NUMBERVALUE("1.234,5",",;",".")', 1234.5],
    ['NUMBERVALUE("1.234,5",",",".;")', 1234.5],
    ['NUMBERVALUE("1😀234٫5","٫decimal","😀group")', 1234.5],
    ['NUMBERVALUE("1😀5","😀decimal",",group")', 1.5],
    ['NUMBERVALUE("1.234,5%%",",;",".;")', 0.12345],
    ['NUMBERVALUE(" ",",;",".;")', 0],
    ['NUMBERVALUE("1.5",".decimal",".group")', "#VALUE!"],
    ['NUMBERVALUE("1😀5","😀decimal","😀group")', "#VALUE!"],
    ['NUMBERVALUE("1.5","",",group")', "#VALUE!"],
    ['NUMBERVALUE("1.5",".decimal","")', "#VALUE!"],
    ['NUMBERVALUE("abc",",;",".;")', "#VALUE!"],
    ['NUMBERVALUE("1,5,5",",;",".;")', "#VALUE!"],
    ['NUMBERVALUE("1,5.0",",;",".;")', "#VALUE!"],
    ['NUMBERVALUE("1.234,5;",",;",".;")', "#VALUE!"],
    ['NUMBERVALUE("28-Nov-2026",".decimal",",group")', "#VALUE!"],
    ['NUMBERVALUE(1/0,".decimal",",group")', "#DIV/0!"],
    ['NUMBERVALUE("1.5",1/0,",group")', "#DIV/0!"],
    ['NUMBERVALUE("1.5",".decimal",NA())', "#N/A"]
  ] as const)("uses the first separator characters in %s", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Numbers", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({
      kind: typeof expected === "number" ? "number" : "error", value: expected
    });
  });

  it("recalculates referenced separators and dependent balances", () => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Numbers", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "1.234,5" } },
      { row: 0, column: 1, value: { kind: "string", value: ",;" } },
      { row: 0, column: 2, value: { kind: "string", value: ".;" } },
      { row: 0, column: 3, formula: "=NUMBERVALUE(A1,B1,C1)", value: { kind: "blank" } },
      { row: 0, column: 4, formula: "=10000+IFERROR(D1,0)", value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells.slice(3).map(cell => cell.value)).toEqual([
      { kind: "number", value: 1234.5 },
      { kind: "number", value: 11234.5 }
    ]);
  });
});

describe("monetary-text", () => {
  it.each([
    ['IFERROR(--Invoices!B1,0)+IFERROR(--Invoices!B2,0)', 1285, "C"],
    ['--Invoices!B1', 1250, "C"], ['--Invoices!B2', 35, "C"],
    ['--"$1,250.50"', 1250.5, "C"], ['--"($1,250.50)"', -1250.5, "C"],
    ['"$5"+2', 7, "C"], ['2*"$5"', 10, "C"], ['"$5"-2', 3, "C"],
    ['"$5"/2', 2.5, "C"], ['"$5"^2', 25, "C"], ['"$5"%', .05, "C"],
    ['SUM(--{"$5","$10"})', 15, "C"], ['SUM({"$5","$10"}*2)', 30, "C"],
    ['--" $-5 "', -5, "C"], ['--"$"', "#VALUE!", "C"],
    ['--"$$5"', "#VALUE!", "C"], ['--"$1e309"', "#VALUE!", "C"],
    ['--"$1.250,50"', 1250.5, "de_DE"],
    ['--"$oops"', "#VALUE!", "C"], ['--"$1,25"', "#VALUE!", "C"],
    ['--"TRUE"', "#VALUE!", "C"], ['SUM(Invoices!B1:B2)', 0, "C"],
    ['Invoices!B1=1250', false, "C"],
  ] as const)("coerces monetary operands in %s (%s, %s)", (formula, value, locale) => {
    const book = recalculateWorkbook({ sheets: [
      { id: "invoices", name: "Invoices", cells: [
        { row: 0, column: 1, value: { kind: "string", value: "$1250" } },
        { row: 1, column: 1, value: { kind: "string", value: "35" } },
      ] },
      { id: "report", name: "Report",
        formulaGroups: formula.includes("{") ? [{ id: "array", kind: "array", expression: `=${formula}`,
          range: { startRow: 0, endRow: 0, startColumn: 1, endColumn: 1 } }] : [], cells: [
        { row: 0, column: 1, formula: `=${formula}`, ...(formula.includes("{") ? { formulaGroup: "array" } : {}), value: { kind: "blank" } },
      ] },
    ] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale, timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 10000 },
    }, true);
    expect(book.sheets[1]!.cells[0]!.value).toEqual({
      kind: typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "error", value,
    });
  });
});
