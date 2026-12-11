import { describe, expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Cell, CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function calculate(formula: string, cells: Cell[] = []) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Calendar", cells: [
    { row: 0, column: 2, formula, value: { kind: "blank" } }, ...cells
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
}

describe.each(["NETWORKDAYS", "NETWORKDAYS.INTL"])("%s text date references", name => {
  it.each([0, 1])("rejects stored and formula text in date argument %i", argument => {
    for (const input of ["June 1, 2026", "45658"]) {
      for (const formula of [undefined, `="${input}"`]) {
        const cells: Cell[] = [
          { row: 0, column: 0, value: { kind: "number", value: 45658 } },
          { row: 0, column: 1, value: { kind: "number", value: 45660 } }
        ];
        cells[argument] = { row: 0, column: argument, ...(formula ? { formula } : {}),
          value: formula ? { kind: "blank" } : { kind: "string", value: input } };
        expect(calculate(`=${name}(A1,B1)`, cells)).toEqual({ kind: "error", value: "#VALUE!" });
      }
    }
  });

  it.each(["A1", "(A1)", "$A$1", "Calendar!A1", "A1:A1", 'INDIRECT("A1")', "OFFSET(A1,0,0)"])
    ("rejects text through reference %s", reference => {
      expect(calculate(`=${name}(${reference},45660)`, [
        { row: 0, column: 0, value: { kind: "string", value: "June 1, 2026" } }
      ])).toEqual({ kind: "error", value: "#VALUE!" });
    });

  it.each([0, 1])("preserves upstream errors in date argument %i", argument => {
    for (const value of ["#DIV/0!", "#N/A", "#REF!"]) {
      const cells: Cell[] = [
        { row: 0, column: 0, value: { kind: "number", value: 45658 } },
        { row: 0, column: 1, value: { kind: "number", value: 45660 } }
      ];
      cells[argument] = { row: 0, column: argument, value: { kind: "error", value } };
      expect(calculate(`=${name}(A1,B1)`, cells)).toEqual({ kind: "error", value });
    }
  });

  it("preserves numeric DATE formula references", () => {
    expect(calculate(`=${name}(A1,B1)`, [
      { row: 0, column: 0, formula: "=DATE(2025,1,1)", value: { kind: "blank" } },
      { row: 0, column: 1, formula: "=DATE(2025,1,3)", value: { kind: "blank" } }
    ])).toEqual({ kind: "number", value: 3 });
  });

  // Compatibility controls: direct string coercion is outside the referenced-cell rule.
  it.each(['"June 1, 2026","July 1, 2026"', '"June "&"1, 2026","July 1, 2026"'])
    ("preserves direct text coercion for %s", args => {
      expect(calculate(`=${name}(${args})`)).toEqual({ kind: "number", value: 23 });
    });

  it.each(['IF(TRUE,A1,0)', '(IF(TRUE,A1,0))', 'IFERROR(A1,0)', 'A1&""'])
    ("preserves text expression coercion for %s", expression => {
      expect(calculate(`=${name}(${expression},"July 1, 2026")`, [
        { row: 0, column: 0, value: { kind: "string", value: "June 1, 2026" } }
      ])).toEqual({ kind: "number", value: 23 });
    });

  it.each([0, 1])("checks each referenced array element in date argument %i", argument => {
    const formula = `=${name}(${argument === 0 ? "A1:A3,45660" : "45658,A1:A3"})`;
    const output = recalculateWorkbook({ sheets: [{ id: "s", name: "Calendar",
      formulaGroups: [{ id: "a", kind: "array", expression: formula,
        range: { startRow: 0, endRow: 2, startColumn: 1, endColumn: 1 } }],
      cells: [
        { row: 0, column: 0, value: { kind: "string", value: "June 1, 2026" } },
        { row: 1, column: 0, value: { kind: "number", value: argument === 0 ? 45658 : 45660 } },
        { row: 2, column: 0, value: { kind: "error", value: "#N/A" } },
        { row: 0, column: 1, formula, formulaGroup: "a", value: { kind: "blank" } }
      ] }] }, context, true);
    expect(output.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value)).toEqual([
      { kind: "error", value: "#VALUE!" }, { kind: "number", value: 3 }, { kind: "error", value: "#N/A" }
    ]);
  });
});

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/DATE_AND_TIME/NETWORKDAYS_NETWORKDAYS.INTL.xlsx, Sheet1!A60:D60.
it("saves VALUE caches while preserving text inputs, live formulas and numeric controls", async () => {
  const inputs: CellValue[][] = [
    [{ kind: "string", value: "June 1, 2026" }, { kind: "string", value: "July 1, 2026" }],
    [{ kind: "number", value: 45658 }, { kind: "number", value: 45660 }]
  ];
  const book: Workbook = { sheets: [{ id: "s", name: "Calendar", cells: inputs.flatMap((values, row) => [
    ...values.map((value, column) => ({ row: row + 1, column, value })),
    ...["NETWORKDAYS", "NETWORKDAYS.INTL"].map((name, column) => ({
      row: row + 1, column: column + 2, formula: `=${name}(A${row + 2},B${row + 2})`, value: { kind: "blank" as const }
    }))
  ]) }] };
  const input = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  const calculated = recalculateWorkbook(input, context, true);
  const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
  for (const cell of input.sheets[0]!.cells) {
    const value = cell.formula ? cell.row === 1 ? { kind: "error", value: "#VALUE!" } : { kind: "number", value: 3 } : cell.value;
    expect(saved.sheets[0]!.cells.find(savedCell => savedCell.row === cell.row && savedCell.column === cell.column))
      .toMatchObject({ row: cell.row, column: cell.column, value,
        ...(cell.formula ? { formula: cell.formula, cachedResult: value, formulaDirty: false } : {}) });
  }
  expect(calculate("=DATEVALUE(A1)", [
    { row: 0, column: 0, value: { kind: "string", value: "June 1, 2026" } }
  ])).toEqual({ kind: "number", value: 46174 });
});
