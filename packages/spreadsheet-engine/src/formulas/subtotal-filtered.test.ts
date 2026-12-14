import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { UnsupportedRecord, Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";
import expected from "./fixtures/subtotal-filtered.json" with { type: "json" };

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Cache-free XLSX; expectations independently calculated and checked against
// LibreOffice 24.2.7. Rows 3/5 are filtered, row 6 is manually hidden outside A1:B5.
it("recalculates all 22 SUBTOTAL selectors with filtered/manual rows and errors", async () => {
  const input = await readXlsx(await readFile(new URL("./fixtures/subtotal-filtered.xlsx", import.meta.url)), context);
  expect(input.sheets.flatMap(sheet => sheet.cells.filter(cell => cell.formula)).every(cell => cell.value.kind === "blank")).toBe(true);
  const result = recalculateWorkbook(input, context, true);
  for (const sheet of result.sheets) {
    const values = expected[sheet.name as keyof typeof expected];
    for (const [index, value] of values.entries()) {
      const cell = sheet.cells.find(cell => cell.row === index + 1 && cell.column === 4)!;
      if (typeof value === "number") {
        expect.soft(cell.value.kind, `${sheet.name}: ${cell.formula}`).toBe("number");
        if (cell.value.kind === "number") expect.soft(cell.value.value, `${sheet.name}: ${cell.formula}`).toBeCloseTo(value, 8);
      } else expect.soft(cell.value, `${sheet.name}: ${cell.formula}`).toEqual({ kind: "error", value });
    }
  }
  const saved = await readXlsx(await createXlsxWriter("2008")(result, [], context), context);
  for (const [index, sheet] of saved.sheets.entries()) {
    const original = input.sheets[index]!;
    expect(sheet.cells.filter(cell => cell.formula).map(cell => [cell.row, cell.column, cell.formula]))
      .toEqual(original.cells.filter(cell => cell.formula).map(cell => [cell.row, cell.column, cell.formula]));
    expect(sheet.rows?.filter(row => row.hidden)).toEqual(original.rows?.filter(row => row.hidden));
    expect(sheet.unsupportedRecords?.filter(record => record.kind === "autoFilter"))
      .toEqual(original.unsupportedRecords?.filter(record => record.kind === "autoFilter"));
  }
});

it.each(["active", "buttons", "normalized"])("distinguishes %s filters from manual hiding and excludes nested totals", mode => {
  const field = { name: "filterColumn", attributes: { colId: "0" }, children: mode === "buttons" ? [] : [
    { name: "filters", children: [{ name: "filter", attributes: { val: "keep" } }] }
  ] };
  const filter: UnsupportedRecord = mode === "normalized" ? {
    source: "Gnumeric_XmlIO:sax", kind: "Filters", disposition: "retained", data: {
      name: "Filters", children: [{ name: "Filter", attributes: { Area: "A2:B4" }, children: [
        { name: "Field", attributes: { Index: "0", Type: "expr", Op0: "eq", Value0: "60", ValueType0: "keep" } }
      ] }]
    }
  } : {
    source: "xlsx", kind: "autoFilter", disposition: "retained", data: {
      name: "autoFilter", attributes: { ref: "A2:B4" }, children: [field]
    }
  };
  const book: Workbook = { sheets: [{ id: "s", name: "Data", unsupportedRecords: [filter],
    rows: [{ index: 1, hidden: true, repetitions: 4 }], cells: [
      ...[1, 2, 4, 8, 16, 32].map((value, row) => ({ row, column: 1, value: { kind: "number" as const, value } })),
      { row: 6, column: 1, formula: "=SUBTOTAL(9,B1:B6)", value: { kind: "blank" } },
      { row: 0, column: 3, formula: "=SUBTOTAL(9,B1:B7)", value: { kind: "blank" } },
      { row: 1, column: 3, formula: "=SUBTOTAL(109,B1:B7)", value: { kind: "blank" } },
      { row: 2, column: 3, formula: "=AGGREGATE(9,4,B1:B6)", value: { kind: "blank" } }
    ] }] };
  const result = recalculateWorkbook(book, context, true);
  expect(result.sheets[0]!.cells.filter(cell => cell.column === 3).map(cell => cell.value)).toEqual([
    { kind: "number", value: mode === "buttons" ? 63 : 51 },
    { kind: "number", value: 33 },
    { kind: "number", value: 63 }
  ]);
});

it("bounds and cancels filtered SUBTOTAL traversal without changing the input", async () => {
  const book = await readXlsx(await readFile(new URL("./fixtures/subtotal-filtered.xlsx", import.meta.url)), context);
  const original = structuredClone(book);
  expect(() => recalculateWorkbook(book, { ...context, limits: { ...context.limits, workbookWork: 100 } }, true))
    .toThrow("ssconvert workbook work limit exceeded");
  const controller = new AbortController(), reason = new Error("cancel subtotal");
  let evaluating = false, ticks = 0;
  expect(() => recalculateWorkbook(book, { ...context, signal: controller.signal }, true, undefined, {
    target: { sheet: book.sheets[2]!.id, row: 1, column: 4 },
    tick() { if (evaluating && ++ticks === 20) controller.abort(reason); }
  }, () => { evaluating = true; })).toThrow(reason);
  expect(ticks).toBe(20);
  expect(book).toEqual(original);
});
