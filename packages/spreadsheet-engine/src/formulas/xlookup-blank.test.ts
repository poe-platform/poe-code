import { readFile } from "node:fs/promises";
import { read, utils } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { setCellText } from "../workbook/updates/index.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it("matches empty lookup cells in both directions and recalculates changed inputs", async () => {
  const input = await readFile(new URL("./fixtures/xlookup-blank.xlsx", import.meta.url));
  const imported = await readXlsx(input, context);
  let book: Workbook = { ...imported, sheets: imported.sheets.map(sheet => ({ ...sheet, cells: [
    ...sheet.cells, { row: 0, column: 7, formula: "=G1*2", value: { kind: "number", value: -1 } }
  ] })) };
  const source = read(input, { sheetStubs: true }).Sheets[imported.sheets[0]!.name]!;
  for (const [pass, [row, column, text, expected]] of ([
    [0, 3, "", 20], [1, 1, "35", 35], [0, 3, "5", "five"], [0, 3, "", 35]
  ] as const).entries()) {
    book = setCellText(book, { sheet: book.sheets[0]!.id, startRow: row, endRow: row,
      startColumn: column, endColumn: column }, text, context);
    book = recalculateWorkbook(book, context, pass === 0);
    const saved = read(await createXlsxWriter("2008")(book, [], context)).Sheets[book.sheets[0]!.name]!;
    for (const address of ["G1", "G2"]) expect(saved[address]).toMatchObject({
      t: typeof expected === "number" ? "n" : "s", v: expected, f: source[address]!.f
    });
    expect(saved.G3).toMatchObject({ t: "s", v: "two", f: source.G3!.f });
    expect(saved.G4).toMatchObject({ t: "s", v: "missing", f: source.G4!.f });
    expect(saved.H1).toMatchObject(typeof expected === "number"
      ? { t: "n", v: expected * 2, f: "G1*2" } : { t: "e", v: 15, f: "G1*2" });
    expect(saved.A1).toMatchObject({ t: "n", v: 2 });
    expect(saved.A2?.v).toBeUndefined();
    expect(saved.A3).toMatchObject({ t: "n", v: 5 });
  }
});

it.each([1, -1])("keeps zero, empty text and false typed with search mode %s", search => {
  const keys: CellValue[] = [
    { kind: "number", value: 0 }, { kind: "string", value: "" }, { kind: "boolean", value: false }
  ];
  const formulas = ['=XLOOKUP(0,A1:A3,B1:B3)', '=XLOOKUP("",A1:A3,B1:B3)', '=XLOOKUP(FALSE,A1:A3,B1:B3)'];
  const book: Workbook = { sheets: [{ id: "s", name: "Sheet", cells: [
    ...keys.flatMap((value, row) => [
      { row, column: 0, value }, { row, column: 1, value: { kind: "number" as const, value: row + 10 } }
    ]),
    ...formulas.map((formula, row) => ({ row, column: 3,
      formula: formula.slice(0, -1) + `,"missing",0,${search})`, value: { kind: "blank" as const } }))
  ] }] };
  const result = recalculateWorkbook(book, context, true);
  expect(result.sheets[0]!.cells.filter(cell => cell.column === 3).map(cell => cell.value)).toEqual(
    [10, 11, 12].map(value => ({ kind: "number", value })));
});

it("searches empty keys when the lookup argument is omitted", () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 2 } },
    { row: 0, column: 1, value: { kind: "number", value: 10 } },
    { row: 1, column: 1, value: { kind: "number", value: 20 } },
    { row: 0, column: 3, formula: '=XLOOKUP(,A1:A2,B1:B2,"missing")', value: { kind: "blank" } }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[3]!.value).toEqual({ kind: "number", value: 20 });
});

// Saved Microsoft Excel caches, IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// LOOKUP_AND_REFERENCE/XLOOKUP.xlsx, ExactMatch!U12:V20. No live Excel execution.
it("matches every original Excel empty-cell case and its cached result type", async () => {
  const input = await readFile(new URL("./fixtures/xlookup-excel.xlsx", import.meta.url));
  const before = read(input).Sheets.ExactMatch!;
  const imported = await readXlsx(input, context);
  const book = { ...imported, sheets: imported.sheets.map(sheet => {
    const selected = { ...sheet, cells: sheet.cells.map(cell => {
      const cached = { ...cell };
      delete cached.formulaGroup;
      if (sheet.name !== "ExactMatch" || ![20, 21].includes(cell.column) || cell.row < 11 || cell.row > 19) delete cached.formula;
      return cached;
    }) };
    delete selected.formulaGroups;
    return selected;
  }) };
  const result = recalculateWorkbook(book, context, true).sheets.find(sheet => sheet.name === "ExactMatch")!;
  for (let row = 11; row <= 19; row++) for (const column of [20, 21]) {
    const address = utils.encode_cell({ r: row, c: column });
    expect(before[address]).toMatchObject({ t: "n", v: 0 });
    const cell = result.cells.find(cell => cell.row === row && cell.column === column)!;
    expect(cell.formula, address).toBe(`=${before[address]!.f}`);
    expect(cell.value, address).toEqual({ kind: "number", value: 0 });
  }
});

it.each([false, true])("selects first and last empty keys in horizontal=%s ranges", horizontal => {
  const book: Workbook = { sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 2 } },
    ...[10, 20, 30].map((value, index) => ({ row: horizontal ? 1 : index,
      column: horizontal ? index : 1, value: { kind: "number" as const, value } })),
    ...[1, -1].map((search, row) => ({ row, column: 6, value: { kind: "blank" as const },
      formula: `=XLOOKUP(Z1,${horizontal ? "A1:C1,A2:C2" : "A1:A3,B1:B3"},"missing",0,${search})` }))
  ] }] };
  const result = recalculateWorkbook(book, context, true);
  expect(result.sheets[0]!.cells.filter(cell => cell.column === 6).map(cell => cell.value)).toEqual(
    [20, 30].map(value => ({ kind: "number", value })));
});

it("keeps caller range limits even when an empty key would match immediately", () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 3, formula: '=XLOOKUP(Z1,A1:A100,B1:B100,"missing")', value: { kind: "blank" } }
  ] }] };
  expect(() => recalculateWorkbook(book, { ...context, limits: { ...context.limits, cells: 20 } }, true))
    .toThrow("ssconvert lookup limit exceeded");
});
