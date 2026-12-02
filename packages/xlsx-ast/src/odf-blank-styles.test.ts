import type { Workbook } from "@poe-code/spreadsheet-ast";
import { gnode } from "./xlsx-metadata.js";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createXlsxWriter, createXlsxStreamWriter, readXlsx } from "./xlsx.js";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";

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

for (const kind of ["table-cell", "covered-table-cell"]) for (const streamed of [false, true]) it(`bounds repeated ODS ${kind} styles and preserves populated cells (streamed: ${streamed})`, async () => {
  const context = { signal: new AbortController().signal, own() {}, limits: { ...defaultSsconvertLimits, cells: 20 },
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const style = { gnumeric: gnode("Style", {}, [gnode("StyleBorder", {}, [gnode("Left", { Style: 2, Color: "0:0:0" })])]) };
  const book: Workbook = { sheets: [{ id: "Sheet1", name: "Sheet1", size: { rows: 1048576, columns: 16384 },
    cells: [{ row: 2, column: 1, value: { kind: "number", value: 7 } }],
    unsupportedRecords: [{ source: "Gnumeric_OpenCalc:openoffice", kind, disposition: "retained",
      data: { row: 0, column: 0, rows: 1048576, columns: 16384, style, format: "yyyy.mm.dd" } }] }] };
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
  expect(cells.filter(cell => cell.value.kind === "blank").map(cell => cell.format)).toEqual(Array(5).fill("yyyy.mm.dd"));
  expect(cells.find(cell => cell.value.kind === "number")?.format).not.toBe("yyyy.mm.dd");
  await expect(createXlsxWriter("2008")(book, [], { ...context, limits: { ...context.limits, cells: 4 } })).rejects.toThrow("styled cells");
});

for (const streamed of [false, true]) it(`preserves explicit empty covered styles around ODS merges (streamed: ${streamed})`, async () => {
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const book = await readOdf(readFileSync(new URL("../../safe-bash-command-soffice/src/fixtures/merged-autofill.ods", import.meta.url)), context);
  const chunks: Uint8Array[] = [];
  if (streamed) for await (const chunk of createXlsxStreamWriter("2008")(book, [], context)) chunks.push(chunk);
  const output = streamed ? Buffer.concat(chunks) : await createXlsxWriter("2008")(book, [], context);
  const reopened = (await readXlsx(output, context)).sheets[0]!;
  const original = book.sheets[0]!;
  expect(reopened.merges).toEqual(original.merges);
  expect(reopened.merges).toHaveLength(182);
  expect(reopened.cells.filter(cell => cell.value.kind !== "blank").map(cell => [cell.row, cell.column, cell.value]))
    .toEqual(original.cells.map(cell => [cell.row, cell.column, cell.value]));
  expect(original.cells).toHaveLength(267);
  expect(reopened.cells.filter(cell => cell.formula).map(cell => cell.formula))
    .toEqual(original.cells.filter(cell => cell.formula).map(cell => cell.formula));
  expect(reopened.cells.filter(cell => cell.formula)).toHaveLength(3);
  // These 75 boxes explicitly apply the B9 style to every covered cell.
  // Other merges in the fixture deliberately use different covered styles.
  const boxStyle = original.cells.find(cell => cell.row === 8 && cell.column === 1)!.style;
  let checked = 0;
  for (const merge of reopened.merges!) {
    const sourceAnchor = original.cells.find(cell => cell.row === merge.startRow && cell.column === merge.startColumn);
    if (JSON.stringify(sourceAnchor?.style) !== JSON.stringify(boxStyle)) continue;
    checked++;
    const anchor = reopened.cells.find(cell => cell.row === merge.startRow && cell.column === merge.startColumn)!;
    const border = metadataNode(anchor.style?.gnumeric)?.children.find(node => node.name === "StyleBorder");
    expect(border).toBeDefined();
    for (let row = merge.startRow; row <= merge.endRow; row++) for (let column = merge.startColumn; column <= merge.endColumn; column++) {
      const cell = reopened.cells.find(cell => cell.row === row && cell.column === column);
      expect(metadataNode(cell?.style?.gnumeric)?.children.find(node => node.name === "StyleBorder"), `${row}:${column}`).toEqual(border);
    }
  }
  expect(checked).toBe(75);
});

for (const streamed of [false, true]) it(`preserves ODS empty date formats through XLSX (streamed: ${streamed})`, async () => {
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const input = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0">
    <office:automatic-styles>
      <number:date-style style:name="date"><number:year number:style="long"/><number:text>.</number:text><number:month number:style="long"/><number:text>.</number:text><number:day number:style="long"/></number:date-style>
      <style:style style:name="blank" style:family="table-cell" style:data-style-name="date"/>
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Data">
      <table:table-row><table:table-cell table:style-name="blank"/><table:table-cell table:style-name="blank" office:value-type="float" office:value="45356"/></table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
  const book = await readOdf(input, context);
  expect(book.sheets[0]!.cells).toHaveLength(1);
  expect(book.sheets[0]!.unsupportedRecords!.find(record => record.kind === "table-cell")!.data).toMatchObject({ format: 'yyyy"."mm"."dd' });
  const chunks: Uint8Array[] = [];
  if (streamed) for await (const chunk of createXlsxStreamWriter("2008")(book, [], context)) chunks.push(chunk);
  const output = streamed ? Buffer.concat(chunks) : await createXlsxWriter("2008")(book, [], context);
  const cells = (await readXlsx(output, context)).sheets[0]!.cells;
  expect(cells.map(cell => [cell.value, cell.format])).toEqual([
    [{ kind: "blank" }, 'yyyy"."mm"."dd'], [{ kind: "number", value: 45356 }, 'yyyy"."mm"."dd']
  ]);
});
