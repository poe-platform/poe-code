import { describe, expect, it } from "vitest";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// DATE_AND_TIME/WEEKDAY_WEEKNUM_ISOWEEKNUM_1900.xlsx, WEEKNUM!S1:S10.
describe.each(["1900", "1904"] as const)("WEEKNUM return types in the %s calendar", dateSystem => {
  function calculate(formula: string, cells: Cell[] = []) {
    return recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 2, formula, value: { kind: "blank" } }, ...cells
    ] }] }, context, true).sheets[0]!.cells[0]!.value;
  }

  it.each([true, false])("rejects stored and formula-produced %s return types", value => {
    for (const formula of [undefined, value ? "=TRUE()" : "=FALSE()", value ? "=1=1" : "=1=0"]) {
      const cell: Cell = { row: 0, column: 0, ...(formula ? { formula } : {}),
        value: formula ? { kind: "blank" } : { kind: "boolean", value } };
      expect(calculate("=WEEKNUM(DATE(2026,1,1),A1)", [cell]))
        .toEqual({ kind: "error", value: "#VALUE!" });
      expect(calculate("=WEEKDAY(DATE(2026,1,1),A1)", [cell]))
        .toEqual(value ? { kind: "number", value: 5 } : { kind: "error", value: "#NUM!" });
    }
  });

  it.each(["TRUE", "FALSE", "TRUE()", "FALSE()", "1=1", "1=0"])("rejects inline logical %s", method => {
    expect(calculate(`=WEEKNUM(DATE(2026,1,1),${method})`))
      .toEqual({ kind: "error", value: "#VALUE!" });
  });

  it.each([
    ['"invalid",TRUE', "#VALUE!"], ["-1,TRUE", "#NUM!"], ["-1,FALSE", "#NUM!"],
    ["#DIV/0!,TRUE", "#DIV/0!"], ["#N/A,FALSE", "#N/A"],
    ["TRUE,#REF!", "#VALUE!"], ["-1,#N/A", "#NUM!"]
  ])("preserves date and error precedence for %s", (args, value) => {
    expect(calculate(`=WEEKNUM(${args})`)).toEqual({ kind: "error", value });
  });

  it("preserves Boolean types, modern dates, live formulas and typed XLSX caches", async () => {
    const modes: Cell[] = [
      { row: 0, column: 0, value: { kind: "boolean", value: true } },
      { row: 1, column: 0, value: { kind: "boolean", value: false } },
      { row: 2, column: 0, formula: "=TRUE()", value: { kind: "blank" } },
      { row: 3, column: 0, formula: "=1=0", value: { kind: "blank" } },
      { row: 4, column: 0, value: { kind: "number", value: 1 } },
      { row: 5, column: 0, value: { kind: "number", value: 2 } }
    ];
    const book: Workbook = { dateSystem, sheets: [{ id: "s", name: "Checks", cells: [
      ...modes,
      { row: 0, column: 1, value: { kind: "number", value: dateSystem === "1900" ? 46023 : 44561 } },
      ...modes.map((_, row): Cell => ({ row, column: 2,
        formula: `=WEEKNUM($B$1,A${row + 1})`, value: { kind: "blank" } }))
    ] }] };
    const input = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
    const calculated = recalculateWorkbook(input, context, true);
    const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
    expect(saved.dateSystem).toBe(dateSystem);
    for (const cell of input.sheets[0]!.cells) {
      const value = cell.column === 2 ? cell.row < 4
        ? { kind: "error", value: "#VALUE!" } : { kind: "number", value: 1 }
        : cell.formula ? { kind: "boolean", value: cell.row === 2 } : cell.value;
      expect(saved.sheets[0]!.cells.find(result => result.row === cell.row && result.column === cell.column))
        .toMatchObject({ row: cell.row, column: cell.column, value,
          ...(cell.formula ? { formula: cell.formula, cachedResult: value, formulaDirty: false } : {}) });
    }
  });
});
