import type { Workbook } from "@poe-code/spreadsheet-ast";
import { gnode } from "./xlsx-metadata.js";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createXlsxWriter, createXlsxStreamWriter, readXlsx } from "./xlsx.js";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";

it("preserves the source blank borders without values", async () => {
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const input = readFileSync(new URL("../../safe-bash-command-soffice/src/fixtures/normal-column-chart.ods", import.meta.url));
  const book = await readOdf(input, context);
  const output = await createXlsxWriter("2008")(book, [], context);
  const xml = new TextDecoder().decode(readZipArchiveEntries(output).get("xl/worksheets/sheet1.xml")!);
  expect(xml).toContain('r="A10"');
  expect(xml).toContain('r="B10"');
  const cells = (await readXlsx(output, context)).sheets[0]!.cells;
  for (const [column, edge] of [[0, "Left"], [1, "Right"]] as const) {
    const cell = cells.find(cell => cell.row === 9 && cell.column === column)!;
    expect(cell.value).toEqual({ kind: "blank" });
    const borders = metadataNode(cell.style?.gnumeric)!.children.find(node => node.name === "StyleBorder")!;
    expect(borders.children.find(node => node.name === edge)?.attributes).toMatchObject({ Style: "2", Color: "0:0:0" });
  }
});

for (const streamed of [false, true]) it(`bounds repeated ODS blank styles and preserves populated cells (streamed: ${streamed})`, async () => {
  const context = { signal: new AbortController().signal, own() {}, limits: { ...defaultSsconvertLimits, cells: 20 },
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const style = { gnumeric: gnode("Style", {}, [gnode("StyleBorder", {}, [gnode("Left", { Style: 2, Color: "0:0:0" })])]) };
  const book: Workbook = { sheets: [{ id: "Sheet1", name: "Sheet1", size: { rows: 1048576, columns: 16384 },
    cells: [{ row: 2, column: 1, value: { kind: "number", value: 7 } }],
    unsupportedRecords: [{ source: "Gnumeric_OpenCalc:openoffice", kind: "table-cell", disposition: "retained",
      data: { row: 0, column: 0, rows: 1048576, columns: 16384, style } }] }] };
  const source = { metadata: { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: [] })) },
    async *cells() { yield* book.sheets[0]!.cells; } };
  const chunks: Uint8Array[] = [];
  if (streamed) for await (const chunk of createXlsxStreamWriter("2008")(source, [], context)) chunks.push(chunk);
  const output = streamed ? Buffer.concat(chunks) : await createXlsxWriter("2008")(book, [], context);
  const cells = (await readXlsx(output, context)).sheets[0]!.cells;
  expect(cells).toHaveLength(6);
  expect(cells.filter(cell => cell.value.kind === "blank")).toHaveLength(5);
  expect(cells.find(cell => cell.row === 2 && cell.column === 1)?.value).toEqual({ kind: "number", value: 7 });
  expect(cells[0]!.style?.gnumeric).toBeDefined();
  await expect(createXlsxWriter("2008")(book, [], { ...context, limits: { ...context.limits, cells: 4 } })).rejects.toThrow("styled cells");
});
