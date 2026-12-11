import { describe, expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

describe.each(["NETWORKDAYS", "NETWORKDAYS.INTL"])("%s holidays", name => {
  const weekend = name.endsWith(".INTL") ? "1," : "";
  function calculate(holidays: string, values: CellValue[] = []) {
    return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
      { row: 0, column: 1, formula: `=${name}(45658,45660,${weekend}${holidays})`, value: { kind: "blank" } },
      ...values.map((value, row) => ({ row, column: 0, value }))
    ] }] }, context, true).sheets[0]!.cells[0]!.value;
  }

  it.each([true, false])("rejects boolean holiday %s as a literal, reference, or range member", value => {
    const boolean: CellValue = { kind: "boolean", value };
    const date: CellValue = { kind: "number", value: 45658 };
    for (const [holidays, values] of [
      [value ? "TRUE" : "FALSE", []],
      ["A1", [boolean]],
      ["A1:A3", [date, boolean, date]],
      ["A1:A3", [boolean, date, date]],
      ["A1:A3", [date, date, boolean]]
    ] as const) {
      expect(calculate(holidays, [...values])).toEqual({ kind: "error", value: "#VALUE!" });
    }
  });

  it.each([
    ["blank", [{ kind: "blank" }], 3],
    ["numeric", [{ kind: "number", value: 45658 }], 2],
    ["repeated, blank and out-of-range", [
      { kind: "number", value: 45658 }, { kind: "blank" },
      { kind: "number", value: 45658 }, { kind: "number", value: 45657 },
      { kind: "number", value: 45661 }
    ], 2]
  ] satisfies [string, CellValue[], number][])("preserves %s holidays", (_label, values, value) => {
    expect(calculate(`A1:A${values.length}`, values)).toEqual({ kind: "number", value });
  });

  it.each(["#DIV/0!", "#N/A"])("propagates holiday error %s", value => {
    expect(calculate("A1:A2", [{ kind: "number", value: 45658 }, { kind: "error", value }]))
      .toEqual({ kind: "error", value });
  });
});

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/DATE_AND_TIME/NETWORKDAYS_NETWORKDAYS.INTL.xlsx, Sheet1!H26:I26.
it("saves VALUE caches for boolean holidays while preserving formulas, inputs and the numeric control", async () => {
  const values: CellValue[] = [{ kind: "boolean", value: true }, { kind: "boolean", value: false },
    { kind: "number", value: 45658 }];
  const book: Workbook = { sheets: [{ id: "s", name: "Calendar", cells: values.flatMap((value, index) => [
    { row: index + 1, column: 0, value: { kind: "number", value: 45658 } },
    { row: index + 1, column: 1, value: { kind: "number", value: 45660 } },
    { row: index + 1, column: 2, value },
    { row: index + 1, column: 3, formula: `=NETWORKDAYS(A${index + 2},B${index + 2},C${index + 2})`, value: { kind: "blank" } },
    { row: index + 1, column: 4, formula: `=NETWORKDAYS.INTL(A${index + 2},B${index + 2},1,C${index + 2})`, value: { kind: "blank" } }
  ]) }] };
  const input = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  const calculated = recalculateWorkbook(input, context, true);
  const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
  for (const cell of input.sheets[0]!.cells) {
    const value = cell.formula ? cell.row === 3 ? { kind: "number", value: 2 } : { kind: "error", value: "#VALUE!" } : cell.value;
    expect(saved.sheets[0]!.cells.find(savedCell => savedCell.row === cell.row && savedCell.column === cell.column))
      .toMatchObject({ row: cell.row, column: cell.column, value,
        ...(cell.formula ? { formula: cell.formula, cachedResult: value, formulaDirty: false } : {}) });
  }
});
