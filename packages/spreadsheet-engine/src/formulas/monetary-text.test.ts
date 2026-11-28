import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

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
