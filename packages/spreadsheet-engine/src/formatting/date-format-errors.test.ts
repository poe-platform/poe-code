import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "../formulas/evaluator.js";
import { formatText, type FormatHost } from "./number-format.js";

const host: FormatHost = {
  book: {}, tick() {}, context: {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  }
};

it.each(["mm###", "yyyy0", "dd?", "#mm", "[h]0"])("returns a cell error for mixed date and numeric placeholders: %s", pattern => {
  expect(formatText({ kind: "number", value: 45292 }, pattern, host))
    .toEqual({ kind: "error", value: "#VALUE!" });
});

it.each([
  [45292, "yyyy-mm-dd", "2024-01-01"],
  [1234.5, "#,##0.00", "1,234.50"],
  [45292, 'mm"###"', "01###"],
  [45292, "mm\\0\\#\\?", "010#?"],
  [0.000001, "ss.000", "00.086"]
] as const)("preserves valid TEXT(%s, %s) formatting", (value, pattern, expected) => {
  expect(formatText({ kind: "number", value }, pattern, host)).toEqual({ kind: "string", value: expected });
});

it("lets IFERROR handle an invalid date format while unrelated formulas calculate", () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: '=TEXT(45292,"mm###")', value: { kind: "blank" } },
    { row: 0, column: 1, formula: '=IFERROR(A1,"Invalid format")', value: { kind: "blank" } },
    { row: 0, column: 2, formula: "=6*7", value: { kind: "blank" } }
  ] }] };
  expect(recalculateWorkbook(book, host.context, true).sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "error", value: "#VALUE!" }, { kind: "string", value: "Invalid format" }, { kind: "number", value: 42 }
  ]);
});

it("keeps unimplemented valid date features explicit even inside IFERROR", () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: '=IFERROR(TEXT(45292,"[DBNum1]yyyy-mm-dd"),"Hidden")', value: { kind: "blank" } }
  ] }] };
  expect(() => recalculateWorkbook(book, host.context, true))
    .toThrow("Unsupported ssconvert feature: format tag [DBNum1]");
});
