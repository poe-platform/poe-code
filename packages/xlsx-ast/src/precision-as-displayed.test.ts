import { expect, it } from "vitest";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 2, operations: 10000 } };

it.each([false, true, undefined])("preserves fullPrecision=%s and invoice caches across XLSX saves", async fullPrecision => {
  let book: Workbook = { ...(fullPrecision === undefined ? {} : { fullPrecision }), sheets: [{ id: "s", name: "Pricing", cells: [
    { row: 0, column: 0, formula: "=1/3", format: "0.00", value: { kind: "number", value: .33 } },
    { row: 1, column: 0, formula: "=A1*10000", format: "0.00", value: { kind: "number", value: 3300 } }
  ] }] };
  for (let save = 0; save < 2; save++) {
    const bytes = await createXlsxWriter("2008")(book, [], context);
    book = await readXlsx(bytes, context);
    expect(book.fullPrecision).toBe(fullPrecision);
    if (save > 0) expect(book.sheets[0]!.cells[1]!.cachedResult).toMatchObject({ value: fullPrecision === false ? 3300 : (1 / 3) * 10000 });
    book = await recalculateWorkbook(book, context, true);
    expect(book.sheets[0]!.cells[1]!.value).toMatchObject({ value: fullPrecision === false ? 3300 : (1 / 3) * 10000 });
  }
});
