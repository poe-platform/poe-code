import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
const cp = "http://schemas.openxmlformats.org/package/2006/metadata/core-properties";

for (const edition of ["2006", "2008"] as const) for (const edited of [false, true])
it.each(["Finance", "財務 & Financé 📊"])(`preserves category %s and core properties (${edition}, edit=${edited})`, async category => {
  const parts = {
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="p" Type="${pkg}/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>`,
    "docProps/core.xml": `<cp:coreProperties xmlns:cp="${cp}" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
      <dc:title>Annual report</dc:title><dc:subject>Budget</dc:subject><dc:creator>Alice</dc:creator><dc:description>Forecast</dc:description>
      <cp:category>${category.replaceAll("&", "&amp;")}</cp:category><cp:keywords>finance budget</cp:keywords><dcterms:created xsi:type="dcterms:W3CDTF">2024-01-02T03:04:05Z</dcterms:created>
    </cp:coreProperties>`
  };
  const input = createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const book = await readXlsx(input, context);
  const properties = { "gsf:category": category, "dc:title": "Annual report", "dc:subject": "Budget", "meta:initial-creator": "Alice",
    "dc:description": "Forecast", "dc:keywords": ["finance", "budget"], "meta:creation-date": "2024-01-02T03:04:05Z" };
  expect(book.properties).toEqual(properties);
  const sheets = book.sheets.map(sheet => edited ? { ...sheet, cells: [...sheet.cells,
    { row: 54, column: 11, value: { kind: "number" as const, value: 99 } }] } : sheet);
  const output = await createXlsxWriter(edition)({ ...book, sheets }, [], context);
  const core = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("docProps/core.xml")!));
  expect(core.children.find(node => node.namespace === cp && node.localName === "category")?.text).toBe(category);
  expect(Object.fromEntries(core.children.map(node => [node.localName, node.text]))).toMatchObject({
    title: "Annual report", subject: "Budget", creator: "Alice", description: "Forecast", keywords: "finance budget", created: "2024-01-02T03:04:05Z"
  });
  const reopened = await readXlsx(output, context);
  expect(reopened.properties).toEqual(properties);
  expect(reopened.sheets[0]!.cells.map(({ row, column, value }) => ({ row, column, value })))
    .toEqual(sheets[0]!.cells.map(({ row, column, value }) => ({ row, column, value })));
});
