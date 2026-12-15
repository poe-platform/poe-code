import { expect, it } from "vitest";
import type { Cell, CellRange, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../../contracts.js";
import { defaultSsconvertLimits } from "../../engine.js";
import { applyConversionUpdates } from "../../conversion/updates.js";
import { enterCellText, setCellText } from "./index.js";
import { recalculateWorkbook } from "./recalculation.js";

const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const range: CellRange = { sheet: "s", startRow: 0, endRow: 1, startColumn: 0, endColumn: 0 };
const anchor = { ...range, endRow: 0 };
function workbook(dynamic = true): Workbook {
  const expression = dynamic ? "=SEQUENCE(2,1,1,1)" : "={1;2}";
  return { sheets: [{ id: "s", name: "Sheet1", formulaGroups: [{
    id: "a", kind: "array", dynamic, expression, range
  }], cells: [
    { row: 0, column: 2, formula: "=SUM(A1:A2)", value: { kind: "number", value: 3 } },
    { row: 1, column: 2, formula: "=SUM(A2)", value: { kind: "number", value: 2 } },
    { row: 2, column: 2, formula: "=C2+1", value: { kind: "number", value: 3 } },
    { row: 0, column: 0, formula: expression, formulaGroup: "a", value: { kind: "number", value: 1 } },
    { row: 1, column: 0, formulaGroup: "a", value: { kind: "number", value: 2 }, format: "0.00", style: { bold: true } }
  ] }] };
}
function cell(book: Workbook, row: number, column = 0): Cell | undefined {
  return book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column);
}

it.each([
  ["7", { kind: "number", value: 7 }, 7],
  ["literal", { kind: "string", value: "literal" }, 0],
  ["", { kind: "blank" }, 0],
  ["=99", { kind: "number", value: 99 }, 99]
] as const)("retires the old spill when its anchor is replaced with %s", (text, value, total) => {
  const original = workbook(), before = structuredClone(original);
  let book = recalculateWorkbook(setCellText(original, anchor, text, context), context);
  expect(cell(book, 1)?.style).toEqual(cell(original, 1)?.style);
  for (let pass = 0; pass < 2; pass++) {
    expect(cell(book, 0)?.value).toEqual(value);
    expect(cell(book, 1)).toMatchObject({ value: { kind: "blank" }, format: "0.00" });
    expect(cell(book, 1)?.formulaGroup).toBeUndefined();
    expect(cell(book, 1)?.formula).toBeUndefined();
    expect(cell(book, 0, 2)?.value).toEqual({ kind: "number", value: total });
    expect(cell(book, 1, 2)?.value).toEqual({ kind: "number", value: 0 });
    expect(cell(book, 2, 2)?.value).toEqual({ kind: "number", value: 1 });
    book = recalculateWorkbook(book, context, true);
  }
  expect(original).toEqual(before);
});

it("updates a replacement dynamic expression and extent through conversion and repeated edits", async () => {
  let book = workbook();
  for (const [text, values] of [["=SEQUENCE(3,1,10,1)", [10, 11, 12]], ["=SEQUENCE(1,1,20,1)", [20]]] as const) {
    book = await applyConversionUpdates(book, { input: { kind: "resource", uri: "/input.xlsx" }, updateExpressions: [`A1=${text}`] },
      { codecs: [], environment: context.environment }, context, () => {});
    for (let pass = 0; pass < 2; pass++) {
      expect([0, 1, 2].map(row => cell(book, row)?.value ?? { kind: "blank" }))
        .toEqual([0, 1, 2].map(row => row < values.length ? { kind: "number", value: values[row] } : { kind: "blank" }));
      expect(book.sheets[0]!.formulaGroups).toMatchObject([{ dynamic: true, expression: text,
        range: { startRow: 0, endRow: values.length - 1, startColumn: 0, endColumn: 0 } }]);
      expect(cell(book, 0, 2)?.value).toEqual({ kind: "number", value: values.slice(0, 2).reduce((a: number, b) => a + b, 0) });
      book = recalculateWorkbook(book, context, true);
    }
  }
});

it.each([false, true])("honors complete array replacements (dynamic=%s)", dynamic => {
  for (const [text, values, total] of [["7", [7, 7], 14], ["", [undefined, undefined], 0], ["=ROW()+1", [2, 3], 5]] as const) {
    let book = recalculateWorkbook(setCellText(workbook(dynamic), range, text, context), context);
    for (let pass = 0; pass < 2; pass++) {
      expect([0, 1].map(row => cell(book, row)?.value)).toEqual(values.map(value => value === undefined ? { kind: "blank" } : { kind: "number", value }));
      expect(cell(book, 0, 2)?.value).toEqual({ kind: "number", value: total });
      expect(book.sheets[0]!.formulaGroups ?? []).toEqual([]);
      book = recalculateWorkbook(book, context, true);
    }
  }
});

it("rejects partial legacy array edits without mutating the input", () => {
  const original = workbook(false), before = structuredClone(original);
  for (const target of [anchor, { ...range, startRow: 1 }])
    expect(() => enterCellText(original, target, "7", context)).toThrow("part of an array");
  expect(original).toEqual(before);
});

it("preserves user blockers when retiring or replacing an anchor", () => {
  const original = setCellText(workbook(), { ...range, startRow: 1 }, "777", context);
  for (const text of ["7", "=SEQUENCE(3)"]) {
    const book = recalculateWorkbook(setCellText(original, anchor, text, context), context);
    expect(cell(book, 1)?.value).toEqual({ kind: "number", value: 777 });
    expect(cell(book, 0)?.value).toEqual(text === "7" ? { kind: "number", value: 7 } : { kind: "error", value: "#SPILL!" });
  }
});


it("retains shared groups and unrelated caches while invalidating former spill consumers", () => {
  const input = workbook(), sheet = input.sheets[0]!;
  const original: Workbook = { ...input, sheets: [{ ...sheet, formulaGroups: [...sheet.formulaGroups!, {
    id: "shared", kind: "shared", expression: "=SUM(A2)", range: { startRow: 0, endRow: 1, startColumn: 1, endColumn: 1 }
  }], cells: [...sheet.cells,
    { row: 0, column: 1, formulaGroup: "shared", formula: "=SUM(A2)", value: { kind: "number", value: 2 } },
    { row: 1, column: 1, formulaGroup: "shared", formula: "=SUM(A3)", value: { kind: "number", value: 0 } },
    { row: 2, column: 1, formula: "=1/0", value: { kind: "number", value: 42 } }
  ] }] };
  const book = recalculateWorkbook(setCellText(original, anchor, "7", context), context);
  expect(book.sheets[0]!.formulaGroups).toEqual([original.sheets[0]!.formulaGroups![1]]);
  expect(cell(book, 0, 1)?.value).toEqual({ kind: "number", value: 0 });
  expect(cell(book, 1, 1)?.value).toEqual({ kind: "number", value: 0 });
  expect(cell(book, 2, 1)?.value).toEqual({ kind: "number", value: 42 });
});
