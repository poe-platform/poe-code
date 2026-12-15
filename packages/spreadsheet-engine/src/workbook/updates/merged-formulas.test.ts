import { expect, it } from "vitest";
import type { Cell, CellRange, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../../contracts.js";
import { setCellText } from "./index.js";
import { recalculateWorkbook } from "./recalculation.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { cells: 100, sheets: 1, inputBytes: 10000, outputBytes: 10000, operations: 50 }
};
const merge: CellRange = { sheet: "s", startRow: 0, endRow: 1, startColumn: 0, endColumn: 1 };
function workbook(covered: Cell[] = []): Workbook {
  return { sheets: [{ id: "s", name: "Sheet1", merges: [merge], cells: [
    { row: 0, column: 0, value: { kind: "number", value: 5 } },
    ...["=SUM(A1:B2)", "=COUNTA(A1:B2)", "=SUM(B2)"].map((formula, index): Cell => ({
      row: 0, column: index + 2, formula, value: { kind: "blank" }
    })), ...covered
  ] }] };
}

// Recorded Gnumeric 1.12.56 results: merge cleanup runs before formula recalculation.
it.each([
  { label: "covered formula", range: { ...merge, startRow: 1, startColumn: 1 }, text: "=9", values: [5, undefined, undefined, 9], totals: [14, 2, 9], formulas: [undefined, undefined, undefined, "=9"] },
  { label: "range formula", range: merge, text: "=ROW()+COLUMN()", values: [2, 3, 3, 4], totals: [12, 4, 4], formulas: Array(4).fill("=ROW()+COLUMN()") },
  { label: "range numbers", range: merge, text: "7", values: [7, undefined, undefined, undefined], totals: [7, 1, 0], formulas: [] },
  { label: "covered number", range: { ...merge, startRow: 1, startColumn: 1 }, text: "9", values: [5, undefined, undefined, undefined], totals: [5, 1, 0], formulas: [] },
  { label: "anchor formula", range: { ...merge, endRow: 0, endColumn: 0 }, text: "=11", values: [11, undefined, undefined, undefined], totals: [11, 1, 0], formulas: ["=11"] }
])("preserves native merge entry behavior for $label", ({ range, text, values, totals, formulas }) => {
  const original = workbook(), before = structuredClone(original);
  let result = setCellText(original, range, text, context);
  for (let pass = 0; pass < 2; pass++) {
    result = recalculateWorkbook(result, context, true);
    const sheet = result.sheets[0]!;
    const entries = [[0, 0], [0, 1], [1, 0], [1, 1]].map(([row, column]) => sheet.cells.find(cell => cell.row === row && cell.column === column));
    expect(entries.map(cell => cell?.value.kind === "number" ? cell.value.value : undefined)).toEqual(values);
    expect(entries.map(cell => cell?.formula)).toEqual(Array.from({ length: 4 }, (_, index) => formulas[index]));
    expect(sheet.cells.filter(cell => cell.column >= 2).map(cell => cell.value)).toEqual(totals.map(value => ({ kind: "number", value })));
    expect(sheet.merges).toEqual([merge]);
  }
  expect(original).toEqual(before);
});

it("preserves formulas only in blank covered cells, including stored styled blanks", () => {
  const book = workbook([
    { row: 0, column: 1, value: { kind: "number", value: 0 } },
    { row: 1, column: 0, value: { kind: "string", value: "" } },
    { row: 1, column: 1, value: { kind: "blank" }, format: "0.00" }
  ]);
  const sheet = recalculateWorkbook(setCellText(book, merge, "=ROW()+COLUMN()", context), context).sheets[0]!;
  expect(sheet.cells.find(cell => cell.row === 0 && cell.column === 1)).toMatchObject({ value: { kind: "blank" } });
  expect(sheet.cells.find(cell => cell.row === 1 && cell.column === 0)).toMatchObject({ value: { kind: "blank" } });
  expect(sheet.cells.filter(cell => cell.formula && cell.column < 2).map(cell => [cell.row, cell.column])).toEqual([[0, 0], [1, 1]]);
  expect(sheet.cells.find(cell => cell.row === 1 && cell.column === 1)).toMatchObject({ formula: "=ROW()+COLUMN()", value: { kind: "number", value: 4 }, format: "0.00" });
});

it("clears populated covered formulas on range replacement and on later anchor edits", () => {
  const original = workbook([{ row: 1, column: 1, value: { kind: "blank" }, cachedResult: { kind: "number", value: 9 }, formula: "=9" }]);
  for (const [range, text] of [[merge, "=ROW()+COLUMN()"], [{ ...merge, endRow: 0, endColumn: 0 }, "11"]] as const) {
    const covered = setCellText(original, range, text, context).sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 1)!;
    expect(covered).toEqual({ row: 1, column: 1, value: { kind: "blank" } });
  }
});

it("relocates mixed references across blank merged followers", () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Sheet1", cells: [], merges: [merge] }] };
  expect(setCellText(book, merge, "=$D1+E$1+$F$1", context).sheets[0]!.cells.map(cell => cell.formula))
    .toEqual(["=$D1+E$1+$F$1", "=$D1+F$1+$F$1", "=$D2+E$1+$F$1", "=$D2+F$1+$F$1"]);
});
