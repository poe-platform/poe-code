import { describe, expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

describe.each(["1900", "1904"] as const)("ISOWEEKNUM in the %s date system", dateSystem => {
  function calculate(formula: string, cells: Cell[] = []) {
    return recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "S", cells: [
      { row: 0, column: 1, formula, value: { kind: "blank" } }, ...cells
    ] }] }, context, true).sheets[0]!.cells[0]!.value;
  }

  // Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // DATE_AND_TIME/WEEKDAY_WEEKNUM_ISOWEEKNUM_1900.xlsx, WEEKNUM!A16/X16.
  it.each([-1, -0.5, -0.000001, -1462])("rejects negative serial %s before date rounding", serial => {
    expect(calculate(`=ISOWEEKNUM(${serial})`)).toEqual({ kind: "error", value: "#NUM!" });
    expect(calculate(`=ERROR.TYPE(ISOWEEKNUM(${serial}))`)).toEqual({ kind: "number", value: 6 });
    for (const formula of [undefined, `=${serial}`]) {
      expect(calculate("=ISOWEEKNUM(A1)", [{ row: 0, column: 0,
        ...(formula ? { formula } : {}), value: { kind: "number", value: serial } }]))
        .toEqual({ kind: "error", value: "#NUM!" });
    }
  });

  it.each([true, false])("preserves Boolean %s coercion for literals and references", value => {
    const expected = { kind: "number", value: dateSystem === "1900" ? 52 : 53 };
    expect(calculate(`=ISOWEEKNUM(${value ? "TRUE" : "FALSE"})`)).toEqual(expected);
    for (const formula of [undefined, value ? "=TRUE()" : "=FALSE()", value ? "=1=1" : "=1=0"]) {
      expect(calculate("=ISOWEEKNUM(A1)", [{ row: 0, column: 0,
        ...(formula ? { formula } : {}), value: { kind: "boolean", value } }])).toEqual(expected);
    }
  });

  it.each([
    ["=ISOWEEKNUM(DATE(2026,1,1))", 1],
    ["=ISOWEEKNUM(DATE(2021,1,1))", 53],
    ["=ISOWEEKNUM(DATE(2025,12,29))", 1],
    ["=ISOWEEKNUM(0)", dateSystem === "1900" ? 52 : 53],
    ["=ISOWEEKNUM(1)", dateSystem === "1900" ? 52 : 53],
    ["=ISOWEEKNUM(59)", 9],
    ["=ISOWEEKNUM(61)", 9],
    [`=ISOWEEKNUM(${dateSystem === "1900" ? 46023 : 44561}.5)`, 1]
  ] as const)("preserves %s", (formula, value) => {
    expect(calculate(formula)).toEqual({ kind: "number", value });
  });

  it.each(["#DIV/0!", "#N/A", "#REF!", "#VALUE!"])("propagates %s", value => {
    expect(calculate(`=ISOWEEKNUM(${value})`)).toEqual({ kind: "error", value });
    expect(calculate("=ISOWEEKNUM(A1)", [{ row: 0, column: 0, formula: `=${value}`,
      value: { kind: "blank" } }])).toEqual({ kind: "error", value });
  });

  it("preserves typed errors, modern dates and live formulas through XLSX recalculation", async () => {
    const serials = [-1, -0.5, -0.000001, dateSystem === "1900" ? 46023 : 44561];
    const book: Workbook = { dateSystem, sheets: [{ id: "s", name: "Checks", cells: serials.flatMap((value, row) => [
      { row, column: 0, value: { kind: "number", value } },
      { row, column: 1, formula: `=ISOWEEKNUM(A${row + 1})`, value: { kind: "blank" } }
    ]) }] };
    const input = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
    const calculated = recalculateWorkbook(input, context, true);
    const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
    expect(saved.dateSystem).toBe(dateSystem);
    for (const cell of input.sheets[0]!.cells) {
      const value = !cell.formula ? cell.value : serials[cell.row]! < 0
        ? { kind: "error", value: "#NUM!" } : { kind: "number", value: 1 };
      expect(saved.sheets[0]!.cells.find(result => result.row === cell.row && result.column === cell.column))
        .toMatchObject({ row: cell.row, column: cell.column, value,
          ...(cell.formula ? { formula: cell.formula, cachedResult: value, formulaDirty: false } : {}) });
    }
  });
});
