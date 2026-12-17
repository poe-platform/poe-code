import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createEngine, defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createXlsxStreamWriter, createXlsxWriter, readXlsx } from "./xlsx.js";

it.each(["2006", "2008"] as const)("retains bar chart sheets through XLSX %s buffered and streamed exports", async edition => {
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const input = new Uint8Array(await readFile(new URL("./fixtures/receipts-chartsheet.xlsx", import.meta.url)));
  const book = await readXlsx(input, context);
  expect(book.sheets.map(sheet => sheet.name)).toEqual(["Receipts", "Management report"]);
  expect(book.sheets[1]!.unsupportedRecords).toContainEqual(expect.objectContaining({ kind: "chart-sheet", disposition: "retained" }));
  const source = { metadata: { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: [] })) }, async *cells(id: string) { yield* book.sheets.find(sheet => sheet.id === id)!.cells; } };
  const outputs = [await createXlsxWriter(edition)(book, [], context)];
  for (const stream of [createXlsxStreamWriter(edition)(book, [], context), createXlsxStreamWriter(edition)(source, [], context)]) {
    const chunks: Uint8Array[] = [];
    for await (const bytes of stream) chunks.push(bytes);
    outputs.push(Buffer.concat(chunks));
  }
  for (const output of outputs) {
    const reopened = await readXlsx(output, context);
    expect(reopened.sheets.map(sheet => sheet.name)).toEqual(book.sheets.map(sheet => sheet.name));
    expect(reopened.sheets[0]!.cells.map(({ row, column, value }) => ({ row, column, value })))
      .toEqual(book.sheets[0]!.cells.map(({ row, column, value }) => ({ row, column, value })));
    expect(reopened.sheets[1]!.unsupportedRecords?.[0]?.data).toEqual(book.sheets[1]!.unsupportedRecords?.[0]?.data);
  }
});

it.each(["2006", "2008"] as const)("refuses XLSX %s exports of unrepresented BIFF chart sheets before writing bytes", async edition => {
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const book = { sheets: [{ id: "Graph2", name: "Graph2", cells: [] }], unsupportedRecords: [
    { source: "biff", kind: "non-worksheet", disposition: "dropped" as const, data: { name: "Graph2", type: 0x20 } }
  ] };
  await expect(createXlsxWriter(edition)(book, [], context)).rejects.toMatchObject({ code: "unsupported-feature" });
  const source = { metadata: book, async *cells() {} };
  for (const stream of [createXlsxStreamWriter(edition)(book, [], context), createXlsxStreamWriter(edition)(source, [], context)]) {
    let written = 0;
    await expect((async () => {
      for await (const bytes of stream) written += bytes.length;
    })()).rejects.toMatchObject({ code: "unsupported-feature" });
    expect(written).toBe(0);
  }
});

it("retains chart sheets when worksheet cells and axes use working storage", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/receipts-chartsheet.xlsx", import.meta.url)));
  const chunks: Uint8Array[] = [];
  const engine = createEngine({ workingFiles: { fs: createMemoryFuseFileSystem(), directory: "/" }, codecs: [{
    id: "xlsx", description: "", extensions: ["xlsx"], sourceAxes: true, read: readXlsx, readSource: readXlsx,
    readWorkbookSource: (source, context) => readXlsx(source, context, true),
    writeWorkbookSource: createXlsxStreamWriter("2008"), writeStream: createXlsxStreamWriter("2008")
  }] });
  try {
    await engine.convert({ input: { kind: "stream", filename: "input.xlsx", source: [input] }, importType: "xlsx", exportType: "xlsx",
      destination: { kind: "stream", sink: { async write(bytes) { chunks.push(bytes.slice()); } } }
    }, { signal: new AbortController().signal });
    const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" } };
    const saved = await readXlsx(Buffer.concat(chunks), context);
    expect(saved.sheets.map(sheet => sheet.name)).toEqual(["Receipts", "Management report"]);
    expect(saved.sheets[1]!.unsupportedRecords).toContainEqual(expect.objectContaining({ kind: "chart-sheet", disposition: "retained" }));
  } finally { await engine.dispose(); }
});
