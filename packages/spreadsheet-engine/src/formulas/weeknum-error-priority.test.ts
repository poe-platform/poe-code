import { describe, expect, it } from "vitest";
import type { Cell, CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Saved Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// DATE_AND_TIME/WEEKDAY_WEEKNUM_ISOWEEKNUM.xlsx, WEEKNUM!Q13/R13/P14/Q14/R14.
const cases = [
  [true, "=1/0", "#VALUE!"], [true, "=NA()", "#VALUE!"],
  [-1, "abc", "#NUM!"], [-1, "=1/0", "#NUM!"], [-1, "=NA()", "#NUM!"],
  [true, 2, "#VALUE!"], [-1, 2, "#NUM!"], [45351, 2, 9],
  [45351, "=1/0", "#DIV/0!"], [45351, "=NA()", "#N/A"], [45351, "abc", "#VALUE!"]
] as const;

describe.each(["1900", "1904"] as const)("WEEKNUM error priority in the %s calendar", dateSystem => {
  it("validates dates before methods and retains typed caches and IFNA behavior", async () => {
    const book: Workbook = { dateSystem, sheets: [{ id: "s", name: "Checks", cells: cases.flatMap(([date, method], row): Cell[] => [
      { row, column: 0, value: typeof date === "boolean" ? { kind: "boolean", value: date }
        : { kind: "number", value: date > 0 && dateSystem === "1904" ? date - 1462 : date } },
      { row, column: 1, ...(typeof method === "string" && method.startsWith("=")
        ? { formula: method, value: { kind: "blank" } as const }
        : { value: typeof method === "number" ? { kind: "number", value: method } : { kind: "string", value: method } }) },
      { row, column: 2, formula: `=WEEKNUM(A${row + 1},B${row + 1})`, value: { kind: "blank" } },
      { row, column: 3, formula: `=IFNA(C${row + 1},"caughtNA")`, value: { kind: "blank" } }
    ]) }] };
    const input = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
    const calculated = recalculateWorkbook(input, context, true);
    const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
    for (const [row, [, , expected]] of cases.entries()) {
      const value: CellValue = typeof expected === "number" ? { kind: "number", value: expected } : { kind: "error", value: expected };
      for (const column of [2, 3]) {
        const result = column === 3 && expected === "#N/A" ? { kind: "string", value: "caughtNA" } : value;
        expect(calculated.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)?.value).toEqual(result);
        expect(saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)).toMatchObject({
          value: result, cachedResult: result, formulaDirty: false,
          formula: input.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)!.formula
        });
      }
    }
  });

  it.each(["NA()", "{#N/A;#N/A;#N/A}"])("preserves per-element validation with method %s", method => {
    const calculated = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Checks", cells: [], formulaGroups: [{
      id: "weeks", kind: "array", expression: `=WEEKNUM({TRUE;-1;45351},${method})`,
      range: { startRow: 0, startColumn: 0, endRow: 2, endColumn: 0 }
    }] }] }, context, true);
    for (const [row, value] of ["#VALUE!", "#NUM!", "#N/A"].entries()) {
      expect(calculated.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 0)?.value)
        .toEqual({ kind: "error", value });
    }
  });

  it("keeps WEEKDAY's existing method-error precedence", () => {
    const calculated = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula: "=WEEKDAY(-1,NA())", value: { kind: "blank" } }
    ] }] }, context, true);
    expect(calculated.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#N/A" });
  });
});
