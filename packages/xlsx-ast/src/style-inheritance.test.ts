import { expect, it } from "vitest";
import { expandAxes } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const font = (text: string) => ({ name: "Style", attributes: {}, text: "", children: [
  { name: "Font", attributes: { Unit: "12" }, text, children: [] }
] });

for (const edition of ["2006", "2008"] as const) it(`preserves explicit zero and row/column inheritance (${edition})`, async () => {
  const normal = font("Calibri");
  const bytes = await createXlsxWriter(edition)({ view: { defaultStyle: normal }, sheets: [{
    id: "s", name: "Data", columns: [{ index: 0, repetitions: 2, style: { gnumeric: font("Arial") } },
      { index: 3, style: { gnumeric: font("Arial") } }],
    rows: [{ index: 1, style: { gnumeric: font("Courier New") } }],
    cells: [0, 1].flatMap(row => [
      { row, column: 0, value: { kind: "string" as const, value: "Explicit" }, style: { gnumeric: normal } },
      { row, column: 1, value: { kind: "string" as const, value: "Inherited" } },
      { row, column: 2, value: { kind: "string" as const, value: "Fallback" } },
      { row, column: 3, value: { kind: "string" as const, value: "Line\nbreak" } }
    ]).concat([0, 1].map(row => ({ row, column: 4,
      value: { kind: "string" as const, value: "Explicit" }, style: { gnumeric: normal } })))
  }] }, [], context);
  const sheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")!));
  const rows = sheet.children.find(n => n.localName === "sheetData")!.children;
  for (const row of rows) {
    expect(row.children[0]!.attributes.find(a => a.localName === "s")?.value).toBe("0");
    expect(row.children[1]!.attributes.some(a => a.localName === "s")).toBe(false);
  }
  const reread = await readXlsx(bytes, context);
  const families = reread.sheets[0]!.cells.map(cell => metadataNode(cell.style?.gnumeric)?.children.find(n => n.name === "Font")?.text);
  expect(families).toEqual(["Calibri", "Arial", "Calibri", "Arial", "Calibri", "Calibri", "Courier New", "Courier New", "Courier New", "Calibri"]);
  const saved = await createXlsxWriter(edition)(reread, [], context);
  const reopened = await readXlsx(saved, context);
  expect([...expandAxes(reopened.sheets[0]!.columns ?? [])].map(column =>
    metadataNode(column.style?.gnumeric)?.children.find(n => n.name === "Font")?.text)).toEqual(["Arial", "Arial", "Arial"]);
  expect(reopened.sheets[0]!.cells.map(cell =>
    metadataNode(cell.style?.gnumeric)?.children.find(n => n.name === "Font")?.text)).toEqual(families);
});
