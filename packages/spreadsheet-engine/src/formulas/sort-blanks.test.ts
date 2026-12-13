import { expect, it } from "vitest";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";
import { comparison } from "./values.js";

const context = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// SORTBY expectations project SORT's blank-key rule; the saved Excel fixture
// independently qualifies SORT, not SORTBY with blank sorting keys.
for (const name of ["EXCEL.SORT", "SORTBY"]) for (const horizontal of [false, true]) {
  it.each([1, -1])(`${name} keeps blank keys last and associations intact (horizontal=${horizontal}, order=%s)`, order => {
    const keys: CellValue[] = [{ kind: "blank" }, { kind: "number", value: 0 }, { kind: "string", value: "" },
      { kind: "boolean", value: false }, { kind: "blank" }, { kind: "number", value: 2 }];
    const source = [keys, keys.map((_, index): CellValue => index === 5 ? { kind: "blank" } : { kind: "string", value: String(index) })];
    const formula = name === "EXCEL.SORT"
      ? `=EXCEL.SORT(${horizontal ? "A1:F2" : "A1:B6"},1,${order},${horizontal ? "TRUE" : "FALSE"})`
      : `=SORTBY(${horizontal ? "A1:F2,A1:F1" : "A1:B6,A1:A6"},${order})`;
    const book: Workbook = { sheets: [{ id: "s", name: "s", cells: source.flatMap((values, group) => values.map((value, index) => ({
      row: horizontal ? group : index, column: horizontal ? index : group, value
    }))), formulaGroups: [{ id: "sorted", kind: "array", expression: formula,
      range: { startRow: 9, endRow: horizontal ? 10 : 14, startColumn: 0, endColumn: horizontal ? 5 : 1 } }] }] };
    const unchanged = structuredClone(book);
    const sheet = recalculateWorkbook(book, context, true).sheets[0]!;
    const indices = order === 1 ? [1, 5, 2, 3, 0, 4] : [3, 2, 5, 1, 0, 4];
    for (const [position, index] of indices.entries()) for (const [group, values] of source.entries()) {
      const expected = values[index]!;
      expect(sheet.cells.find(cell => cell.row === 9 + (horizontal ? group : position) && cell.column === (horizontal ? position : group))!.value)
        .toEqual(expected.kind === "blank" ? { kind: "number", value: 0 } : expected);
    }
    expect(book).toEqual(unchanged);
  });
}

it("keeps ordinary blank comparisons and Gnumeric SORT defaults", () => {
  expect(comparison({ kind: "blank" }, { kind: "number", value: 0 })).toBe(0);
  expect(comparison({ kind: "blank" }, { kind: "string", value: "" })).toBe(0);
  expect(comparison({ kind: "blank" }, { kind: "boolean", value: false })).toBe(0);
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "s", cells: [
    { row: 0, column: 0, formula: '=TEXTJOIN(",",0,SORT({2;0;-1}))', value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "string", value: "2,0,-1" });
});

it.each([1, -1])("SORTBY breaks blank-key ties with the next key (order=%s)", order => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "s", cells: [
    { row: 2, column: 0, value: { kind: "number", value: 0 } },
    { row: 3, column: 0, value: { kind: "number", value: 0 } },
    { row: 1, column: 1, value: { kind: "number", value: 0 } },
    { row: 3, column: 1, value: { kind: "number", value: 0 } },
    { row: 0, column: 3, formula: `=TEXTJOIN(",",0,SORTBY({"a";"b";"c";"d"},A1:A4,${order},B1:B4,${order}))`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells.find(cell => cell.column === 3)!.value).toEqual({ kind: "string", value: "d,c,b,a" });
});
