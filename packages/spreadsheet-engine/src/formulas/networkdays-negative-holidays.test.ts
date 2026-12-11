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

function calculate(formula: string, cells: Cell[] = []) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Calendar", cells: [
    { row: 0, column: 3, formula, value: { kind: "blank" } }, ...cells
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
}

describe.each(["NETWORKDAYS", "NETWORKDAYS.INTL"])("%s holiday validation", name => {
  const weekend = name.endsWith(".INTL") ? "1," : "";

  it.each(["-2", "-0.5", "-2147483649", "{45659;-2}", "{45659,-2}", "A1:A2"])("returns NUM for negative holidays in %s", holidays => {
    const cells: Cell[] = [
      { row: 0, column: 0, value: { kind: "number", value: 45659 } },
      { row: 1, column: 0, value: { kind: "number", value: -2 } }
    ];
    const formula = `${name}(45658,45660,${weekend}${holidays})`;
    expect(calculate(`=${formula}`, cells)).toEqual({ kind: "error", value: "#NUM!" });
    expect(calculate(`=ERROR.TYPE(${formula})`, cells)).toEqual({ kind: "number", value: 6 });
  });

  it.each(['"invalid"', '{45659;"invalid"}'])("preserves VALUE for invalid holiday text %s", holidays => {
    expect(calculate(`=${name}(45658,45660,${weekend}${holidays})`))
      .toEqual({ kind: "error", value: "#VALUE!" });
  });

  it.each(["#DIV/0!", "#N/A"])("propagates holiday cell error %s", value => {
    expect(calculate(`=${name}(45658,45660,${weekend}A1:A2)`, [
      { row: 0, column: 0, value: { kind: "number", value: 45659 } },
      { row: 1, column: 0, value: { kind: "error", value } }
    ])).toEqual({ kind: "error", value });
  });

  it.each(["45659", "DATE(2025,1,2)", "{45659;45659}", "A1:A2"])("excludes valid holidays in %s", holidays => {
    expect(calculate(`=${name}(45658,45660,${weekend}${holidays})`, [
      { row: 0, column: 0, value: { kind: "number", value: 45659 } },
      { row: 1, column: 0, formula: "=DATE(2025,1,2)", value: { kind: "blank" } }
    ])).toEqual({ kind: "number", value: 2 });
  });

  // Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // xlsx/tests/calc_tests/DATE_AND_TIME/NETWORKDAYS_NETWORKDAYS.INTL.xlsx, Sheet1!H28:I28, K28=-2.
  it("saves NUM and ERROR.TYPE caches while preserving formulas and holiday input types", async () => {
    const holidays: CellValue[] = [
      { kind: "number", value: -2 }, { kind: "number", value: 45659 },
      { kind: "string", value: "invalid" }, { kind: "error", value: "#DIV/0!" }
    ];
    const values: CellValue[] = [
      { kind: "error", value: "#NUM!" }, { kind: "number", value: 2 },
      { kind: "error", value: "#VALUE!" }, { kind: "error", value: "#DIV/0!" }
    ];
    const book: Workbook = { sheets: [{ id: "s", name: "Calendar", cells: holidays.flatMap((value, index) => {
      const row = index + 1, address = row + 1;
      return [
        { row, column: 0, value: { kind: "number", value: 45658 } },
        { row, column: 1, value: { kind: "number", value: 45660 } },
        { row, column: 2, value },
        { row, column: 3, formula: `=${name}(A${address},B${address},${weekend}C${address})`, value: { kind: "blank" } },
        { row, column: 4, formula: `=ERROR.TYPE(D${address})`, value: { kind: "blank" } }
      ] as Cell[];
    }) }] };
    const input = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
    const calculated = recalculateWorkbook(input, context, true);
    const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
    const errorTypes: CellValue[] = [
      { kind: "number", value: 6 }, { kind: "error", value: "#N/A" },
      { kind: "number", value: 3 }, { kind: "number", value: 2 }
    ];
    for (const cell of input.sheets[0]!.cells) {
      const value = cell.column === 3 ? values[cell.row - 1] : cell.column === 4 ? errorTypes[cell.row - 1] : cell.value;
      expect(saved.sheets[0]!.cells.find(savedCell => savedCell.row === cell.row && savedCell.column === cell.column))
        .toMatchObject({ row: cell.row, column: cell.column, value,
          ...(cell.formula ? { formula: cell.formula, cachedResult: value, formulaDirty: false } : {}) });
    }
  });
});
