import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import type { ImportedValue, Workbook } from "@poe-code/spreadsheet-ast";
import { createXlsxWriter, readXlsx } from "./index.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 10000, sheets: 10, operations: 1000000 } };
const fixture = () => readFile(new URL("./fixtures/complex-icon-set.xlsx", import.meta.url));
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
const child = (node: XmlElement, name: string) => node.children.find(n => n.localName === name)!;
const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const extended = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main";
function part(parts: Map<string, Uint8Array>, path: string): XmlElement {
  expect(parts.has(path), path).toBe(true);
  return parseXml(new TextDecoder().decode(parts.get(path)!));
}
function linked(parts: Map<string, Uint8Array>, source: string, type: string, id?: string): string {
  const slash = source.lastIndexOf("/");
  const rels = part(parts, source.slice(0, slash + 1) + "_rels/" + source.slice(slash + 1) + ".rels");
  const relation = rels.children.find(r => attribute(r, "Type")?.endsWith("/" + type) && (id === undefined || attribute(r, "Id") === id))!;
  expect(relation, type).toBeDefined();
  expect(attribute(relation, "TargetMode")).not.toBe("External");
  const target = new URL(attribute(relation, "Target")!, "https://package/" + source).pathname.slice(1);
  expect(parts.has(target), target).toBe(true);
  return target;
}
function sheets(parts: Map<string, Uint8Array>) {
  const workbook = linked(parts, "", "officeDocument");
  return child(part(parts, workbook), "sheets").children.map(sheet => ({
    name: attribute(sheet, "name"), path: linked(parts, workbook, "worksheet", attribute(sheet, "id"))
  }));
}
function semantic(node: XmlElement): unknown {
  return { name: node.localName, namespace: node.namespace,
    attributes: Object.fromEntries(node.attributes.filter(a => a.namespace !== "http://www.w3.org/2000/xmlns/")
      .map(a => [`${a.namespace}:${a.localName}`, a.value])),
    text: node.text, children: node.children.map(semantic) };
}
function extensions(parts: Map<string, Uint8Array>) {
  return sheets(parts).map(({ name, path }) => {
    const sheet = part(parts, path), extension = child(sheet, "extLst");
    expect(extension, name).toBeDefined();
    expect(sheet.children.at(-1)).toBe(extension);
    return { name, content: semantic(extension) };
  });
}
function cells(book: Workbook) {
  return book.sheets.map(sheet => ({ name: sheet.name, cells: sheet.cells.map(cell => ({
    row: cell.row, column: cell.column, value: cell.value, formula: cell.formula, cachedResult: cell.cachedResult
  })) }));
}

it.each(["2006", "2008"] as const)("retains all five extended icon sets through public %s recalculation and repeated saves", async edition => {
  let bytes: Uint8Array = await fixture();
  const original = readZipArchiveEntries(bytes), expected = extensions(original);
  const imported = await readXlsx(bytes, context);
  expect(imported.sheets.map(sheet => sheet.name)).toEqual(["new icon sets", "custom"]);
  for (let pass = 0; pass < 2; pass++) {
    const diagnostics: string[] = [];
    const book = recalculateWorkbook(await readXlsx(bytes, context), context);
    bytes = await createXlsxWriter(edition)(book, [], { ...context, diagnostic: async d => { diagnostics.push(d.message); } });
    expect(extensions(readZipArchiveEntries(bytes))).toEqual(expected);
    const reopened = await readXlsx(bytes, context);
    expect(cells(reopened)).toEqual(cells(imported));
    expect(reopened.properties).toEqual(imported.properties);
    expect(diagnostics.filter(message => message.includes("sheet '") && message.includes("extLst"))).toEqual([]);
  }
});

it("keeps extensions alongside cell edits, cached formulas, legacy notes and workbook properties", async () => {
  const original = readZipArchiveEntries(await fixture()), book = await readXlsx(await fixture(), context);
  const edited: Workbook = { ...book, properties: { ...book.properties, "dc:title": "Icon ledger", "dc:description": "Retain & edit" },
    sheets: book.sheets.map((sheet, index) => index ? sheet : { ...sheet,
      cells: [...sheet.cells.map(cell => cell.row === 1 && cell.column === 1 ? { ...cell, value: { kind: "number" as const, value: 42 } } : cell),
        { row: 9, column: 0, value: { kind: "number", value: 84 }, formula: "=B2*2", cachedResult: { kind: "number", value: 84 } }],
      unsupportedRecords: [...sheet.unsupportedRecords!, { source: "Gnumeric_XmlIO:sax", kind: "Objects", disposition: "retained", data: {
        name: "Objects", namespace: "http://www.gnumeric.org/v10.dtd", attributes: {}, text: "", children: [{
          name: "CellComment", namespace: "http://www.gnumeric.org/v10.dtd", attributes: { Author: "Reviewer", Text: "Keep this note & its anchor", ObjectBound: "B2" }, text: "", children: []
        }] } }] }) };
  let bytes = await createXlsxWriter("2008")(edited, [], context);
  const first = readZipArchiveEntries(bytes), firstSheet = sheets(first)[0]!;
  const comments = semantic(part(first, linked(first, firstSheet.path, "comments")));
  for (let pass = 0; pass < 2; pass++) {
    const reopened = await readXlsx(bytes, context);
    expect(cells(reopened)).toEqual(cells(edited));
    expect(reopened.properties).toMatchObject({ "dc:title": "Icon ledger", "dc:description": "Retain & edit" });
    const parts = readZipArchiveEntries(bytes), sheet = sheets(parts)[0]!;
    expect(extensions(parts)).toEqual(extensions(original));
    expect(semantic(part(parts, linked(parts, sheet.path, "comments")))).toEqual(comments);
    linked(parts, sheet.path, "vmlDrawing", attribute(child(part(parts, sheet.path), "legacyDrawing"), "id"));
    bytes = await createXlsxWriter("2008")(reopened, [], context);
  }
});

it("preserves edited formula thresholds and custom icon mappings beside standard rules", async () => {
  const book = await readXlsx(await fixture(), context);
  const edit = (value: ImportedValue): ImportedValue => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const node = value as Readonly<Record<string, ImportedValue>>;
    const attributes = node.attributes as Readonly<Record<string, string>>;
    return { ...node,
      ...(node.name === "cfvo" ? { attributes: { ...attributes, type: "formula", gte: "0" } } : {}),
      ...(node.name === "cfIcon" ? { attributes: { ...attributes, iconSet: "3Flags", iconId: "2" } } : {}),
      ...(node.name === "f" ? { text: "'new icon sets'!$B$2+1" } : {}),
      ...(node.name === "sqref" ? { text: "B2:B6 D2:D4" } : {}),
      children: Array.isArray(node.children) ? node.children.map(edit) : [] };
  };
  const colorScale = { name: "conditionalFormatting", namespace: spreadsheet, attributes: { sqref: "F2:F6" }, text: "", children: [{
    name: "cfRule", namespace: spreadsheet, attributes: { type: "colorScale", priority: "10" }, text: "", children: [{
      name: "colorScale", namespace: spreadsheet, attributes: {}, text: "", children: [
        ...["min", "max"].map(type => ({ name: "cfvo", namespace: spreadsheet, attributes: { type }, text: "", children: [] })),
        ...["FFFF0000", "FF00FF00"].map(rgb => ({ name: "color", namespace: spreadsheet, attributes: { rgb }, text: "", children: [] }))
      ] }] }] };
  const edited: Workbook = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet,
    unsupportedRecords: [...sheet.unsupportedRecords!.map(record => record.kind === "extLst" ? { ...record, data: edit(record.data!) } : record),
      { source: "xlsx", kind: "conditionalFormatting", disposition: "retained", data: colorScale }] })) };
  const bytes = await createXlsxWriter("2008")(edited, [], context);
  const reopened = await readXlsx(bytes, context);
  for (const [index, sheet] of reopened.sheets.entries()) {
    expect(sheet.unsupportedRecords!.find(record => record.kind === "extLst")!.data)
      .toEqual(edited.sheets[index]!.unsupportedRecords!.find(record => record.kind === "extLst")!.data);
  }
  for (const sheet of reopened.sheets) {
    expect(metadataNode(sheet.unsupportedRecords!.find(record => record.kind === "conditionalFormatting")!.data))
      .toEqual(metadataNode(colorScale));
  }
});

it.each([
  { name: "future", namespace: "urn:future", attributes: {}, text: "", children: [] },
  { name: "cfRule", namespace: extended, attributes: { type: "dataBar" }, text: "", children: [] },
  { name: "iconSet", namespace: extended, attributes: { "r:id": "missing" }, text: "", children: [] }
])("retains icon rules while warning about a separate unsupported extension: $name", async unknown => {
  const book = await readXlsx(await fixture(), context), diagnostics: string[] = [];
  const edited: Workbook = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet,
    unsupportedRecords: sheet.unsupportedRecords!.map(record => {
      if (record.kind !== "extLst") return record;
      const data = record.data as { children: ImportedValue[] };
      return { ...record, data: { ...data, children: [...data.children, {
        name: "ext", namespace: spreadsheet, attributes: { uri: "{78C0D931-6437-407d-A8EE-F0AAD7539E65}" }, text: "", children: [unknown]
      }] } };
    }) })) };
  const bytes = await createXlsxWriter("2008")(edited, [], { ...context, diagnostic: async d => { diagnostics.push(d.message); } });
  expect(extensions(readZipArchiveEntries(bytes))).toEqual(extensions(readZipArchiveEntries(await fixture())));
  expect(diagnostics.filter(message => message.includes("sheet '") && message.includes("extLst"))).toHaveLength(2);
});

it("allocates new conditional priorities after retained extended icon rules", async () => {
  const book = await readXlsx(await fixture(), context);
  const edited: Workbook = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet,
    unsupportedRecords: [...sheet.unsupportedRecords!, { source: "Gnumeric_XmlIO:sax", kind: "Styles", disposition: "retained", data: {
      name: "Styles", children: [{ name: "StyleRegion", attributes: { startRow: "1", endRow: "5", startCol: "1", endCol: "1" }, children: [{
        name: "Style", children: [{ name: "Condition", attributes: { Operator: "2" }, children: [{ name: "Expression0", text: "5" }, { name: "Style" }] }]
      }] }] } }] })) };
  const parts = readZipArchiveEntries(await createXlsxWriter("2008")(edited, [], context));
  expect(sheets(parts).map(sheet => attribute(child(child(part(parts, sheet.path), "conditionalFormatting"), "cfRule"), "priority")))
    .toEqual(["4", "3"]);
  expect(extensions(parts)).toEqual(extensions(readZipArchiveEntries(await fixture())));
});
