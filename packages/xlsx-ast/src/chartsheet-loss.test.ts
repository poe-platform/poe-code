import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createXlsxStreamWriter, createXlsxWriter, readXlsx } from "./xlsx.js";

it.each(["2006", "2008"] as const)("refuses XLSX %s exports that would delete a chart sheet", async edition => {
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const input = new Uint8Array(await readFile(new URL("./fixtures/receipts-chartsheet.xlsx", import.meta.url)));
  const book = await readXlsx(input, context);
  expect(book.sheets.map(sheet => sheet.name)).toEqual(["Receipts"]);
  expect(book.unsupportedRecords).toContainEqual({
    source: "xl/chartsheets/sheet1.xml", kind: "non-worksheet", disposition: "dropped"
  });
  await expect(createXlsxWriter(edition)(book, [], context)).rejects.toMatchObject({ code: "unsupported-feature" });
  const source = { metadata: { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: [] })) }, async *cells(id: string) { yield* book.sheets.find(sheet => sheet.id === id)!.cells; } };
  for (const stream of [createXlsxStreamWriter(edition)(book, [], context), createXlsxStreamWriter(edition)(source, [], context)]) {
    let written = 0;
    await expect((async () => {
      for await (const bytes of stream) written += bytes.length;
    })()).rejects.toMatchObject({ code: "unsupported-feature" });
    expect(written).toBe(0);
  }
});
