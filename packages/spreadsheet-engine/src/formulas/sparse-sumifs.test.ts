import { readFile } from "node:fs/promises";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { defaultSsconvertLimits } from "../engine.js";
import { expect, it } from "vitest";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 3, operations: 10000, workbookWork: 10000 }
};
const inputs: Cell[] = [
  { row: 0, column: 0, value: { kind: "string", value: "Category" } },
  { row: 0, column: 1, value: { kind: "string", value: "Amount" } },
  { row: 1, column: 0, value: { kind: "string", value: "OK" } },
  { row: 1, column: 1, value: { kind: "number", value: 3 } },
  { row: 2, column: 0, value: { kind: "string", value: "Other" } },
  { row: 2, column: 1, value: { kind: "number", value: 4 } }
];
function workbook(formulas: string[], cells: Cell[] = inputs): Workbook {
  return { sheets: [{ id: "s", name: "Totals", size: { rows: 1048576, columns: 256 }, cells: [
    ...formulas.map((formula, row): Cell => ({ row, column: 2, formula: `=${formula}`, value: { kind: "blank" } })), ...cells
  ] }] };
}

it.each([100, 2000000])("recalculates the eight-formula bounded and whole-column pair within a fixed work budget and cells=%i", cells => {
  for (const [values, criteria] of [["B1:B3", "A1:A3"], ["B:B", "A:A"]]) {
    const book = workbook(Array.from({ length: 8 }, () => `SUMIFS(${values},${criteria},"OK")`));
    const result = recalculateWorkbook(book, { ...context, limits: { ...context.limits, cells } }, true);
    expect(result.sheets[0]!.cells.slice(0, 8).map(cell => cell.value)).toEqual(Array.from({ length: 8 }, () => ({ kind: "number", value: 3 })));
  }
});

it.each([
  ['SUMIFS(B:B,A:A,"OK",D:D,">1")', 3],
  ['SUMIFS(B:B,A:A,"")', 7],
  ['SUMIFS(B:B,A:A,"=")', 7],
  ['SUMIFS(B:B,A:A,0)', 0],
  ['SUMIFS(B:B,A:A,"Missing")', 0],
  ['SUMIF(A:A,"OK",B:B)', 3],
  ['AVERAGEIF(A:A,"OK",B:B)', 3],
  ['AVERAGEIFS(B:B,A:A,"")', 7],
  ['MINIFS(B:B,A:A,"")', 7],
  ['MAXIFS(B:B,A:A,"")', 7],
  ['COUNTIFS(A:A,"",D:D,"")', 1048572],
  ['COUNTIFS(A:A,"OK",D:D,">1")', 1],
  ['SUMIFS(B1:B3,A1:A2,"OK")', "#VALUE!"],
  ['SUMIFS(B1:B3,A1:C1,"OK")', "#VALUE!"]
])("preserves sparse conditional aggregate %s", (formula, expected) => {
  const result = recalculateWorkbook(workbook([formula], [...inputs,
    { row: 1, column: 3, value: { kind: "number", value: 2 } },
    { row: 3, column: 3, value: { kind: "number", value: 2 } },
    { row: 1048575, column: 1, formula: "=7", value: { kind: "blank" } }
  ]), context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: typeof expected === "number" ? "number" : "error", value: expected });
});

it("aligns different row and column origins across sheets in row-major order", () => {
  const book = workbook(['SUMIFS(D2:E3,Other!F5:G6,"OK",Other!I8:J9,">1")'], [
    { row: 2, column: 4, value: { kind: "number", value: 9 } },
    { row: 1, column: 3, value: { kind: "number", value: 3 } }
  ]);
  const result = recalculateWorkbook({ ...book, sheets: [...book.sheets, { id: "t", name: "Other", cells: [
    { row: 4, column: 5, value: { kind: "string", value: "OK" } },
    { row: 5, column: 6, value: { kind: "string", value: "OK" } },
    { row: 7, column: 8, value: { kind: "number", value: 1 } },
    { row: 8, column: 9, value: { kind: "number", value: 2 } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 9 });
});

it("evaluates all stored formulas in range order and only propagates selected value errors", () => {
  const book = workbook(['SUMIFS(B:B,A:A,"OK")'], [
    { row: 1048575, column: 1, formula: "=1/0", value: { kind: "blank" } },
    { row: 1, column: 1, formula: "=NA()", value: { kind: "blank" } },
    { row: 2, column: 1, formula: "=3", value: { kind: "blank" } },
    { row: 2, column: 0, formula: '="OK"', value: { kind: "blank" } },
    { row: 1048575, column: 0, formula: '="OK"', value: { kind: "blank" } }
  ]);
  const evaluated: string[] = [];
  const result = recalculateWorkbook(book, context, true, undefined, undefined,
    position => { if (position.column !== 2) evaluated.push(`${position.row}:${position.column}`); });
  expect(evaluated).toEqual(["1:1", "2:1", "1048575:1", "2:0", "1048575:0"]);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#DIV/0!" });
});

it.each([0, 1])("invalidates dependencies after a new far-down cell in column %i", column => {
  const far: Cell = { row: 1048575, column: column === 0 ? 1 : 0,
    value: column === 0 ? { kind: "number", value: 8 } : { kind: "string", value: "OK" } };
  const book = recalculateWorkbook(workbook(['SUMIFS(B:B,A:A,"OK")'], [...inputs, far]), context, true);
  const changed: Workbook = { ...book, sheets: [{ ...book.sheets[0]!, cells: [...book.sheets[0]!.cells,
    { row: 1048575, column, value: column === 0 ? { kind: "string", value: "OK" } : { kind: "number", value: 8 } }
  ] }] };
  const result = recalculateWorkbook(changed, context, false, undefined, {
    changed: { sheet: "s", row: 1048575, column }, target: { sheet: "s", row: 0, column: 2 }
  });
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 11 });
});

it.each([0, 1])("retains cancellation and work accounting while evaluating column %i", column => {
  const book = workbook(['SUMIFS(B:B,A:A,"OK")'], [{ row: 1048575, column,
    formula: column === 0 ? '="OK"' : "=3", value: { kind: "blank" } }]);
  let evaluating = false;
  expect(() => recalculateWorkbook(book, context, true, undefined, {
    target: { sheet: "s", row: 0, column: 2 }, tick() { if (evaluating) throw new Error("work exhausted"); }
  }, position => { if (position.column === column) evaluating = true; })).toThrow("work exhausted");
  const controller = new AbortController();
  expect(() => recalculateWorkbook(book, { ...context, signal: controller.signal }, true, undefined, undefined,
    position => { if (position.column === column) controller.abort(new Error("cancelled")); })).toThrow("cancelled");
});

it.each(["sumifs-bounded-8.xlsx", "sumifs-whole-8.xlsx"])("preserves eight live formulas and numeric caches in %s", async filename => {
  const ioContext = { ...context, limits: defaultSsconvertLimits };
  const input = await readXlsx(await readFile(new URL(`./fixtures/${filename}`, import.meta.url)), ioContext);
  const formulas = input.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(8);
  const calculated = recalculateWorkbook(input, context, true);
  const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], ioContext), ioContext);
  expect(saved.sheets[0]!.cells.filter(cell => cell.formula)).toHaveLength(8);
  for (const cell of formulas) {
    expect(saved.sheets[0]!.cells.find(savedCell => savedCell.row === cell.row && savedCell.column === cell.column))
      .toMatchObject({ formula: cell.formula, value: { kind: "number", value: 3 }, cachedResult: { kind: "number", value: 3 }, formulaDirty: false });
  }
});

it("aligns whole-column ranges across multiple sheets and columns", () => {
  const book = workbook(['SUMIFS(Totals:Other!D:E,Totals:Other!A:B,"OK")'], [
    { row: 0, column: 0, value: { kind: "string", value: "OK" } },
    { row: 0, column: 3, value: { kind: "number", value: 3 } },
    { row: 0, column: 4, value: { kind: "number", value: 50 } }
  ]);
  const result = recalculateWorkbook({ ...book, sheets: [...book.sheets, {
    id: "t", name: "Other", size: { rows: 1048576, columns: 256 }, cells: [
      { row: 1048575, column: 1, value: { kind: "string", value: "OK" } },
      { row: 1048575, column: 3, value: { kind: "number", value: 100 } },
      { row: 1048575, column: 4, value: { kind: "number", value: 7 } }
    ]
  }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 10 });
});

it("retains matrix inputs for conditional aggregates", () => {
  const result = recalculateWorkbook(workbook(['SUMIF({"OK","Other"},"OK",{3,4})', 'COUNTIFS({"OK","Other"},"OK")']), context, true);
  expect(result.sheets[0]!.cells.slice(0, 2).map(cell => cell.value)).toEqual([
    { kind: "number", value: 3 }, { kind: "number", value: 1 }
  ]);
});
