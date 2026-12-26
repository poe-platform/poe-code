import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createXlsxWriter, createXlsxStreamWriter, readXlsx } from "./xlsx.js";
import { gnode } from "./xlsx-metadata.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

for (const edition of ["2006", "2008"] as const) for (const name of ["array-sparse-row-stale", "sparse-style-control", "sparse-fill-only", "sparse-border-only"]) {
  it(`keeps native ODS gaps sparse with live arrays and blank formatting: ${name} (${edition})`, async () => {
    const input = await readOdf(readFileSync(new URL(`./fixtures/ods-sparse/${name}.ods`, import.meta.url)), context);
    const book = recalculateWorkbook(input, context, true);
    const chunks: Uint8Array[] = [];
    for await (const chunk of createXlsxStreamWriter(edition)(book, [], { ...context,
      limits: { ...context.limits, cells: 20 } })) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const xml = new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet2.xml")!);
    const painted = name !== "array-sparse-row-stale";
    expect(xml.match(/<c /g)).toHaveLength(painted ? 10 : 9);
    expect(xml.match(/<row /g)).toHaveLength(painted ? 4 : 3);
    expect(xml.length).toBeLessThan(5000);
    expect(xml).toContain('defaultRowHeight="12.75"');
    expect(xml).toContain('ref="D10000:E10001"');
    const reopened = await readXlsx(bytes, context);
    const sheet = reopened.sheets[1]!;
    expect(sheet.cells.filter(cell => cell.value.kind !== "blank").map(cell => [cell.row, cell.column, cell.value]))
      .toEqual(book.sheets[1]!.cells.map(cell => [cell.row, cell.column, cell.value]));
    expect(sheet.cells.filter(cell => cell.value.kind !== "blank")).toHaveLength(9);
    expect(sheet.formulaGroups?.map(group => group.range)).toEqual(book.sheets[1]!.formulaGroups?.map(group => group.range));
    expect(sheet.columns?.[0]?.sizePoints).toBeCloseTo(48, 6);
    expect(reopened.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 52 });
    if (painted) {
      const blank = sheet.cells.find(cell => cell.row === 4999 && cell.column === 2)!;
      expect(blank.value).toEqual({ kind: "blank" });
      const style = metadataNode(blank.style?.gnumeric)!;
      if (name !== "sparse-border-only") expect(style.attributes).toMatchObject({ Shade: "1", Back: "FFFF:0:0" });
      if (name !== "sparse-fill-only") expect(style.children.find(node => node.name === "StyleBorder")?.children)
        .toContainEqual(expect.objectContaining({ name: "Bottom", attributes: { Style: "1", Color: "0:0:0" } }));
    }
    const edited = { ...reopened, sheets: reopened.sheets.map((sheet, index) => index !== 1 ? sheet : { ...sheet,
      cells: sheet.cells.map(cell => cell.row || cell.column ? cell : { ...cell, value: { kind: "number" as const, value: 3 } }) }) };
    expect(recalculateWorkbook(edited, context, true).sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 78 });
  });
}

for (const endRow of [127, 999999]) it(`bounds default-gap storage independently of the last used row ${endRow}`, async () => {
  const style = { gnumeric: gnode("Style", { Shade: 0, Back: "FFFF:FFFF:FFFF", PatternColor: "0:0:0" }) };
  const book: Workbook = { sheets: [{ id: "s", name: "Data", size: { rows: 1048576, columns: 16384 },
    columns: [{ index: 0, repetitions: 5, style: { gnumeric: gnode("Style") } }],
    cells: [{ row: 0, column: 0, value: { kind: "number", value: 1 } },
      { row: endRow, column: 4, value: { kind: "number", value: 2 } }],
    unsupportedRecords: [{ source: "Gnumeric_OpenCalc:openoffice", kind: "table-cell", disposition: "retained",
      data: { row: 0, column: 0, rows: endRow + 1, columns: 5, style } }] }] };
  const backing = new Uint8Array(256 * 1024);
  let allocated = 8, written = 0, closed = 0;
  const bytes = await createXlsxWriter("2008")(book, [], { ...context, limits: { ...context.limits, cells: 10, operations: 100000 },
    createWorkingStorage() { return {
      allocate(length) { const at = allocated; allocated += length; expect(allocated).toBeLessThan(backing.length); return at; },
      async read(at, length) { return backing.slice(at, at + length); },
      async write(at, bytes) { written += bytes.length; backing.set(bytes, at); },
      async close() { closed++; }
    }; } });
  expect(written).toBeLessThan(256 * 1024);
  expect(closed).toBe(1);
  expect((await readXlsx(bytes, context)).sheets[0]!.cells).toHaveLength(2);
});

it("preserves explicit blank resets across row and column defaults and gaps", async () => {
  const red = { gnumeric: gnode("Style", { Shade: 1, Back: "FFFF:0:0" }) };
  const book: Workbook = { sheets: [{ id: "s", name: "Data",
    columns: [{ index: 1, repetitions: 2, style: red }],
    rows: [{ index: 1, style: red }, { index: 2, style: { gnumeric: gnode("Style", { Format: "General" }) } }],
    cells: [{ row: 3, column: 4, value: { kind: "number", value: 2 } }],
    unsupportedRecords: [{ source: "Gnumeric_OpenCalc:openoffice", kind: "covered-table-cell", disposition: "retained",
      data: { row: 0, column: 0, rows: 4, columns: 5, style: { gnumeric: gnode("Style") } } }] }] };
  const output = await createXlsxWriter("2008")(book, [], context);
  const sheet = (await readXlsx(output, context)).sheets[0]!;
  expect(sheet.cells.filter(cell => cell.value.kind === "blank").map(cell => [cell.row, cell.column])).toEqual([
    [0, 1], [0, 2], [1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [3, 1], [3, 2]
  ]);
  for (const cell of sheet.cells) expect(metadataNode(cell.style?.gnumeric)?.attributes.Shade).toBe("0");
});

it("inherits matching nondefault formatting without blank cell records", async () => {
  const style = { gnumeric: gnode("Style", { Shade: 1, Back: "FFFF:0:0", Format: "0.00", Locked: 0 },
    [gnode("StyleBorder", {}, [gnode("Bottom", { Style: 1, Color: "0:0:0" })])]) };
  const book: Workbook = { sheets: [{ id: "s", name: "Data", columns: [{ index: 0, repetitions: 5, style }],
    cells: [{ row: 99999, column: 4, value: { kind: "number", value: 2 } }],
    unsupportedRecords: [{ source: "Gnumeric_OpenCalc:openoffice", kind: "table-cell", disposition: "retained",
      data: { row: 0, column: 0, rows: 100000, columns: 5, style } }], size: { rows: 1048576, columns: 16384 } }] };
  const output = await createXlsxWriter("2008")(book, [], { ...context, limits: { ...context.limits, cells: 10 } });
  const sheet = (await readXlsx(output, context)).sheets[0]!;
  expect(sheet.cells).toHaveLength(1);
  expect(sheet.cells[0]!.format).toBe("0.00");
  expect(metadataNode(sheet.cells[0]!.style?.gnumeric)?.attributes).toMatchObject({ Shade: "1", Back: "FFFF:0:0", Locked: "0" });
});
