import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits, createEngine } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { mergeWorkbookSheets } from "./merge.js";
import { recalculateWorkbook } from "../formulas/evaluator.js";
import { renderCellText } from "../formatting/cell-text.js";
const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
function workbook(dateSystem: "1900" | "1904", name: string): Workbook {
  const serial = dateSystem === "1900" ? 46367 : 44905;
  return { dateSystem, sheets: [{ id: name, name, cells: [
    { row: 1, column: 0, value: { kind: "number", value: serial }, format: "yyyy-mm-dd" },
    { row: 1, column: 1, value: { kind: "number", value: 20 } },
    { row: 1, column: 2, value: { kind: "number", value: serial + 1 }, cachedResult: { kind: "number", value: serial + 1 }, formula: "=A2+1", format: "yyyy-mm-dd" },
    { row: 1, column: 3, value: { kind: "number", value: 2.5 }, format: "[h]:mm:ss" },
    { row: 1, column: 4, value: { kind: "number", value: 20 }, format: '0 "days"' }
  ] }] };
}
it.each([["1900", "1904"], ["1904", "1900"], ["1900", "1900"], ["1904", "1904"]] as const)(
  "preserves dates, amounts and live formulas merging %s then %s with published XLSX dependencies", async (first, second) => {
    const inputs = await Promise.all([first, second].map((epoch, i) => createXlsxWriter("2008")(workbook(epoch, `Sheet${i}`), [], context)));
    const engine = createEngine({ codecs: [{ id: "xlsx", description: "XLSX", extensions: ["xlsx"], read: readXlsx, write: createXlsxWriter("2008") }],
      limits: context.limits, environment: context.environment });
    const chunks: Uint8Array[] = [];
    await engine.merge({ inputs: inputs.map((bytes: Uint8Array) => ({ kind: "stream" as const, source: [bytes], filename: "input.xlsx" })),
      destination: { kind: "stream", sink: { async write(bytes) { chunks.push(bytes); } } }, importType: "xlsx", exportType: "xlsx", recalc: true },
    { signal: context.signal });
    const output = await readXlsx(Buffer.concat(chunks), context);
    for (const sheet of output.sheets) {
      expect(await renderCellText(sheet.cells[0]!, output, context, "preserve")).toBe("2026-12-11");
      expect(await renderCellText(sheet.cells[2]!, output, context, "preserve")).toBe("2026-12-12");
      expect(sheet.cells[2]!.formula).toBe("=A2+1");
      expect(sheet.cells[1]!.value).toMatchObject({ value: 20 });
      expect(sheet.cells[3]!.value).toMatchObject({ value: 2.5 });
      expect(sheet.cells[4]!.value).toMatchObject({ value: 20 });
    }
  });
it("converts cached results without recalculation and does not mutate inputs", () => {
  const input = workbook("1904", "Mac"), before = JSON.stringify(input);
  const merged = mergeWorkbookSheets({ sheets: [] }, input, context.limits, context);
  expect(merged.sheets[0]!.cells[0]!.value).toMatchObject({ value: 46367 });
  expect(merged.sheets[0]!.cells[2]!.cachedResult).toMatchObject({ value: 46368 });
  expect(recalculateWorkbook(merged, context, true).sheets[0]!.cells[2]!.cachedResult).toMatchObject({ value: 46368 });
  expect(JSON.stringify(input)).toBe(before);
});
it("rejects the fictional 1900 leap day when converting to 1904", () => {
  const input: Workbook = { dateSystem: "1900", sheets: [{ id: "S", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 60 }, format: "yyyy-mm-dd" }
  ] }] };
  expect(() => mergeWorkbookSheets({ dateSystem: "1904", sheets: [] }, input, context.limits, context)).toThrow("1900-02-29");
});

it.each(["[m]", "[s]", "hh:mm:ss", '0 "yyyy-mm-dd"', "0\\d"])("leaves non-calendar format %s unchanged", format => {
  const book: Workbook = { dateSystem: "1904", sheets: [{ id: "S", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 20.5 }, format }
  ] }] };
  expect(mergeWorkbookSheets({ sheets: [] }, book, context.limits, context).sheets[0]!.cells[0]!.value).toMatchObject({ value: 20.5 });
});
it.each([["1900", 59.5, -1401.5], ["1900", 61.5, -1400.5], ["1904", -1401.5, 59.5], ["1904", -1400.5, 61.5]] as const)(
  "converts %s serial %s across the leap-day boundary", (dateSystem, serial, expected) => {
    const book: Workbook = { dateSystem, sheets: [{ id: "S", name: "S", cells: [
      { row: 0, column: 0, value: { kind: "number", value: serial }, format: "yyyy-mm-dd hh:mm:ss", displayedText: "stale" }
    ] }] };
    const cell = mergeWorkbookSheets({ dateSystem: dateSystem === "1900" ? "1904" : "1900", sheets: [] }, book, context.limits, context).sheets[0]!.cells[0]!;
    expect(cell.value).toMatchObject({ value: expected });
    expect(cell.displayedText).toBeUndefined();
  });
it("rejects calendar and elapsed-time combinations rather than corrupting durations", () => {
  const book: Workbook = { dateSystem: "1904", sheets: [{ id: "S", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 44905 }, format: "yyyy-mm-dd [h]" }
  ] }] };
  expect(() => mergeWorkbookSheets({ sheets: [] }, book, context.limits, context)).toThrow("combined calendar-date and elapsed-time");
});
