import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/LOOKUP_AND_REFERENCE/XMATCH_arrays.xlsx, Sheet1!B14.
const invalid = [
  "=XMATCH(2,{1,2;3,4})",
  "=XMATCH(1,{1,2;3,4})",
  "=XMATCH(3,{1,2;3,4},0,-1)",
  "=XMATCH(2,A1:B2)",
  "=XMATCH(1,A1:B2)",
  "=XMATCH(3,A1:B2,0,-1)",
  "=XMATCH(1,{1,2,3;4,5,6})",
  "=XMATCH(1,{1,2;3,4;5,6})"
];
const vectors = [
  "=XMATCH(2,{1,2,3})",
  "=XMATCH(2,{1;2;3})",
  "=XMATCH(2,A1:B1)",
  "=XMATCH(3,A1:A2,0,-1)"
];
const book: Workbook = { sheets: [{ id: "s", name: "Sheet1", cells: [
  { row: 0, column: 0, value: { kind: "number", value: 1 } },
  { row: 0, column: 1, value: { kind: "number", value: 2 } },
  { row: 1, column: 0, value: { kind: "number", value: 3 } },
  { row: 1, column: 1, value: { kind: "number", value: 4 } }
] }] };

it.each([...invalid.map(formula => [formula, { kind: "error", value: "#VALUE!" }] as const),
  ...vectors.map(formula => [formula, { kind: "number", value: 2 }] as const)
])("validates the lookup array in %s", (formula, expected) => {
  const result = recalculateWorkbook({ sheets: [{ ...book.sheets[0]!, cells: [
    ...book.sheets[0]!.cells, { row: 0, column: 3, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells.at(-1)!.value).toEqual(expected);
});

it("preserves typed XMATCH errors, formulas and live range lookups through XLSX round trips", async () => {
  const formulas = [...invalid, ...vectors, "=D12*2", '=IFERROR(D1,"invalid")'];
  const source: Workbook = { sheets: [{ ...book.sheets[0]!, cells: [
    ...book.sheets[0]!.cells,
    { row: 0, column: 4, value: { kind: "boolean", value: true } },
    ...formulas.map((formula, row) => ({ row, column: 3, formula,
      value: { kind: "number" as const, value: 99 } }))
  ], formulaGroups: [{ id: "matrix", kind: "array", expression: "=A1:B2",
    range: { startRow: 0, startColumn: 6, endRow: 1, endColumn: 7 } }] }] };
  let input = await createXlsxWriter("2008")(recalculateWorkbook(source, context, true), [], context);
  for (const changed of [false, true]) {
    const imported = await readXlsx(input, context);
    const updated: Workbook = { ...imported, sheets: imported.sheets.map(sheet => ({ ...sheet,
      cells: sheet.cells.map(cell => changed && cell.column === 0 && cell.row < 2
        ? { ...cell, value: { kind: "number", value: cell.row === 0 ? 3 : 1 } } : cell)
    })) };
    input = await createXlsxWriter("2008")(recalculateWorkbook(updated, context, true), [], context);
    const saved = read(input).Sheets.Sheet1!;
    for (const [row, formula] of formulas.entries()) expect(saved[`D${row + 1}`]!.f).toBe(formula.slice(1));
    for (let row = 1; row <= invalid.length; row++) expect(saved[`D${row}`]).toMatchObject({ t: "e", v: 15 });
    for (let row = 9; row <= 11; row++) expect(saved[`D${row}`]).toMatchObject({ t: "n", v: 2 });
    expect(saved.D12).toMatchObject({ t: "n", v: changed ? 1 : 2 });
    expect(saved.D13).toMatchObject({ t: "n", v: changed ? 2 : 4 });
    expect(saved.D14).toMatchObject({ t: "s", v: "invalid" });
    expect(saved.E1).toMatchObject({ t: "b", v: true });
    for (const [address, value] of Object.entries({ A1: changed ? 3 : 1, B1: 2, A2: changed ? 1 : 3, B2: 4 })) {
      expect(saved[address]).toMatchObject({ t: "n", v: value });
    }
    expect(saved.G1).toMatchObject({ t: "n", v: changed ? 3 : 1, F: "G1:H2" });
    expect(saved.H1).toMatchObject({ t: "n", v: 2, F: "G1:H2" });
    expect(saved.G2).toMatchObject({ t: "n", v: changed ? 1 : 3, F: "G1:H2" });
    expect(saved.H2).toMatchObject({ t: "n", v: 4, F: "G1:H2" });
    const reopened = await readXlsx(input, context);
    expect(reopened.sheets[0]!.formulaGroups?.map(({ expression, range }) => ({ expression, range }))).toEqual(
      source.sheets[0]!.formulaGroups!.map(({ expression, range }) => ({ expression, range })));
  }
});
