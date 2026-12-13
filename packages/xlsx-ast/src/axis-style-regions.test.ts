import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context = { signal: new AbortController().signal, own() {}, limits: { ...defaultSsconvertLimits, cells: 100 },
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const region = (startRow: number, endRow: number, startCol: number, endCol: number, format: string) => ({
  name: "StyleRegion", attributes: { startRow: String(startRow), endRow: String(endRow), startCol: String(startCol), endCol: String(endCol) },
  children: [{ name: "Style", attributes: { Format: format }, children: [
    { name: "Font", attributes: { Bold: "1", Unit: "12" }, text: "Arial", children: [] },
    { name: "StyleBorder", attributes: {}, children: [{ name: "Bottom", attributes: { Style: "1", Color: "0:0:0" }, children: [] }] }
  ] }]
});

it.each([1, 26])("keeps %i full-column regions sparse and preserves later edits", async columns => {
  const book: Workbook = { sheets: [{ id: "s", name: "Data", size: { rows: 65536, columns: 256 },
    columns: [{ index: 0, repetitions: 30, sizePoints: 90 }],
    cells: [{ row: 0, column: 0, value: { kind: "number", value: 12 } }],
    unsupportedRecords: [{ source: "sylk", kind: "Styles", disposition: "retained", data: { name: "Styles",
      children: Array.from({ length: columns }, (_, column) => region(0, 65535, column, column, "0.00")) } }]
  }] };
  const bytes = await createXlsxWriter("2008")(book, [], context);
  const backing = new Uint8Array(256 * 1024);
  let allocated = 8, written = 0, closed = 0;
  const backed = await createXlsxWriter("2008")(book, [], { ...context, createWorkingStorage() { return {
    allocate(length) { const at = allocated; allocated += length; expect(allocated).toBeLessThan(backing.length); return at; },
    async read(at, length) { return backing.subarray(at, at + length); },
    async write(at, chunk) { written += chunk.length; backing.set(chunk, at); }, async close() { closed++; }
  }; } });
  expect(backed).toEqual(bytes); expect(written).toBeLessThan(512 * 1024); expect(closed).toBe(1);
  const xml = readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")!;
  expect(xml.length).toBeLessThan(4000);
  const root = parseXml(new TextDecoder().decode(xml));
  const rows = root.children.find(n => n.localName === "sheetData")!.children;
  expect(rows).toHaveLength(1); expect(rows[0]!.children).toHaveLength(1);
  const cols = root.children.find(n => n.localName === "cols")!.children;
  expect(cols).toHaveLength(2);
  expect(Object.fromEntries(cols[0]!.attributes.map(a => [a.localName, a.value])))
    .toMatchObject({ min: "1", max: String(columns), customWidth: "1" });
  const imported = await readXlsx(bytes, context);
  expect(imported.sheets[0]!.cells[0]!.format).toBe("0.00");
  expect(JSON.stringify(imported.sheets[0]!.cells[0]!.style)).toContain("Arial");
  expect(JSON.stringify(imported.sheets[0]!.cells[0]!.style)).toContain("Bottom");
  const edited: Workbook = { ...imported, sheets: [{ ...imported.sheets[0]!, cells: [...imported.sheets[0]!.cells,
    { row: 60000, column: columns - 1, value: { kind: "number", value: 34 } },
    { row: 60001, column: 0, value: { kind: "number", value: 56 }, format: "General" }
  ] }] };
  const reread = await readXlsx(await createXlsxWriter("2008")(edited, [], context), context);
  expect(reread.sheets[0]!.cells.map(c => c.format)).toEqual(["0.00", "0.00", "General"]);
});

it("preserves row precedence, geometry and finite styled blanks", async () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Data", size: { rows: 65536, columns: 256 },
    rows: [{ index: 2, repetitions: 3, sizePoints: 25 }],
    cells: [{ row: 3, column: 0, value: { kind: "number", value: 12 } },
      { row: 3, column: 1, value: { kind: "number", value: 42 }, format: "General" }],
    unsupportedRecords: [{ source: "sylk", kind: "Styles", disposition: "retained", data: { name: "Styles", children: [
      region(0, 65535, 0, 0, "0.00"), region(3, 3, 0, 255, "0.000"), region(7, 8, 2, 3, "0%")
    ] } }]
  }] };
  const bytes = await createXlsxWriter("2008")(book, [], context);
  const restored = await readXlsx(bytes, context);
  expect(restored.sheets[0]!.cells.map(c => c.format)).toEqual(["0.000", "General", "0%", "0%", "0%", "0%"]);
  expect(restored.sheets[0]!.rows?.find(r => r.index === 3)?.sizePoints).toBe(25);
  const root = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")!));
  expect(root.children.find(n => n.localName === "sheetData")!.children).toHaveLength(5);
});
