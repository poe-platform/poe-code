import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { createXlsxStreamWriter, createXlsxWriter, readXlsx } from "./xlsx.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const original = await readFile(new URL("./fixtures/rich-error-constant.xlsx", import.meta.url));
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
const child = (node: XmlElement, name: string) => node.children.find(n => n.localName === name)!;

// Independent serialized-workbook oracle: never infer a rich error from its legacy <v>.
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  const document = (name: string) => parseXml(new TextDecoder().decode(parts.get(name)!));
  const target = (owner: string, relation: XmlElement) => posix.resolve("/", posix.dirname(owner), attribute(relation, "Target")!).slice(1);
  const workbookPath = target("", document("_rels/.rels").children.find(n => attribute(n, "Type")!.endsWith("/officeDocument"))!);
  const workbook = document(workbookPath);
  const relations = document(posix.join(posix.dirname(workbookPath), "_rels", posix.basename(workbookPath) + ".rels"));
  const related = (type: string) => {
    const relation = relations.children.find(n => attribute(n, "Type")!.endsWith("/" + type));
    expect(relation, type + " relationship").toBeDefined();
    const path = target(workbookPath, relation!);
    const contentType = document("[Content_Types].xml").children.find(n => attribute(n, "PartName") === "/" + path);
    expect(contentType, path + " content type").toBeDefined();
    expect(attribute(contentType!, "ContentType")).toBe(type === "sheetMetadata"
      ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml"
      : "application/vnd.ms-excel." + type.toLowerCase() + "+xml");
    return document(path);
  };
  const sheetId = attribute(child(workbook, "sheets").children[0]!, "id");
  const sheet = document(target(workbookPath, relations.children.find(n => attribute(n, "Id") === sheetId)!));
  const cells = child(sheet, "sheetData").children.flatMap(row => row.children);
  const metadata = related("sheetMetadata"), rich = related("rdRichValue"), structures = related("rdRichValueStructure");
  const types = related("rdRichValueTypes");
  const error = (address: string) => {
    const cell = cells.find(n => attribute(n, "r") === address)!;
    expect(attribute(cell, "t")).toBe("e");
    expect(child(cell, "v").text).toBe("#VALUE!");
    const vm = attribute(cell, "vm");
    if (vm === undefined) return "#VALUE!";
    const rc = child(child(metadata, "valueMetadata").children[Number(vm) - 1]!, "rc");
    const type = child(metadata, "metadataTypes").children[Number(attribute(rc, "t")) - 1]!;
    expect(attribute(type, "name")).toBe("XLRICHVALUE");
    const future = metadata.children.find(n => n.localName === "futureMetadata" && attribute(n, "name") === "XLRICHVALUE")!;
    const extension = child(child(future.children[Number(attribute(rc, "v"))]!, "extLst"), "ext");
    const value = rich.children[Number(attribute(child(extension, "rvb"), "i"))]!;
    const structure = structures.children[Number(attribute(value, "s"))]!;
    expect(attribute(structure, "t")).toBe("_error");
    const index = structure.children.findIndex(n => attribute(n, "n") === "errorType");
    return ({ 13: "#CALC!", 8: "#SPILL!", 2: "#VALUE!" } as Record<number, string>)[Number(value.children[index]!.text)];
  };
  return { error, cells, metadata, rich, structures, types };
}

it.each(["2006", "2008"] as const)("preserves rich CALC and legacy VALUE errors through no-op and unrelated edits (%s)", async edition => {
  const input = inspect(original);
  expect(input.error("E1")).toBe("#CALC!");
  expect(input.error("J1")).toBe("#VALUE!");
  expect(input.cells.every(cell => !cell.children.some(n => n.localName === "f"))).toBe(true);
  let bytes: Uint8Array = original;
  for (const edit of [false, true]) {
    let book = await readXlsx(bytes, context);
    if (edit) book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: [...sheet.cells,
      { row: 1, column: 0, value: { kind: "number" as const, value: 42 } }] })) };
    const warnings: string[] = [];
    bytes = await createXlsxWriter(edition)(recalculateWorkbook(book, context, true), [], {
      ...context, diagnostic: async d => { warnings.push(d.message); }
    });
    const output = inspect(bytes);
    expect(output.error("E1")).toBe("#CALC!");
    expect(output.error("J1")).toBe("#VALUE!");
    for (const key of ["metadata", "rich", "structures", "types"] as const) expect(output[key].children).toEqual(input[key].children);
    expect(warnings.filter(message => message.includes("metadata") || message.includes("rdRich"))).toEqual([]);
    if (edit) expect(child(output.cells.find(n => attribute(n, "r") === "A2")!, "v").text).toBe("42");
  }
});

it.each([[8, "#SPILL!"], [2, "#VALUE!"]] as const)("preserves rich error type %s in streamed workbook saves", async (type, error) => {
  const parts = readZipArchiveEntries(original);
  parts.set("xl/richData/rdrichvalue.xml", new TextEncoder().encode(
    new TextDecoder().decode(parts.get("xl/richData/rdrichvalue.xml")).split("<v>13</v>").join(`<v>${type}</v>`)));
  const book = await readXlsx(createStoredZipArchive(Object.fromEntries(parts)), context);
  expect(book.sheets[0]!.cells.find(cell => cell.column === 4)!.value).toEqual({ kind: "error", value: error });
  const source = { metadata: { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: [] })) },
    async *cells(id: string) { yield* book.sheets.find(sheet => sheet.id === id)!.cells; } };
  const chunks: Uint8Array[] = [];
  for await (const chunk of createXlsxStreamWriter("2008")(source, [], context)) chunks.push(chunk);
  const output = inspect(Buffer.concat(chunks));
  expect(output.error("E1")).toBe(error);
  expect(output.error("J1")).toBe("#VALUE!");
});

it("detaches value metadata when the rich error cell is replaced", async () => {
  const book = await readXlsx(original, context);
  const edited = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.column === 4 ? { ...cell, value: { kind: "number" as const, value: 7 } } : cell) })) };
  const saved = inspect(await createXlsxWriter("2008")(edited, [], context));
  const cell = saved.cells.find(n => attribute(n, "r") === "E1")!;
  expect(attribute(cell, "vm")).toBeUndefined();
  expect(attribute(cell, "t")).toBeUndefined();
  expect(child(cell, "v").text).toBe("7");
  expect(saved.error("J1")).toBe("#VALUE!");
});

it.each([
  ["xl/richData/_rels/rdrichvalue.xml.rels", "rdRichValue"],
  ["xl/_rels/metadata.xml.rels", "metadata"]
])("rejects dependencies in %s it cannot preserve with a concrete loss reason", async (path, kind) => {
  const parts = readZipArchiveEntries(original);
  parts.set(path!, new TextEncoder().encode(
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="image" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image.png"/>' +
    '</Relationships>'));
  await expect(readXlsx(createStoredZipArchive(Object.fromEntries(parts)), context))
    .rejects.toThrow(`Unsupported XLSX ${kind} relationships: conversion would lose metadata dependencies`);
});

it("preserves unknown ordinary value metadata and its cell reference", async () => {
  const parts = readZipArchiveEntries(original);
  const text = new TextDecoder().decode(parts.get("xl/metadata.xml"));
  parts.set("xl/metadata.xml", new TextEncoder().encode(text.split("XLRICHVALUE").join("VENDOR_METADATA")));
  const input = createStoredZipArchive(Object.fromEntries(parts));
  const bytes = await createXlsxWriter("2008")(await readXlsx(input, context), [], context);
  const saved = readZipArchiveEntries(bytes);
  expect(parseXml(new TextDecoder().decode(saved.get("xl/metadata.xml"))).children).toEqual(parseXml(new TextDecoder().decode(parts.get("xl/metadata.xml"))).children);
  const cells = child(parseXml(new TextDecoder().decode(saved.get("xl/worksheets/sheet1.xml"))), "sheetData").children.flatMap(n => n.children);
  expect(attribute(cells.find(n => attribute(n, "r") === "E1")!, "vm")).toBe("1");
});

// Excel-authored IronCalc INFORMATION/ERROR.TYPE.xlsx, same revision/license as
// rich-error-constant.xlsx. Includes shared formulas, legacy errors and non-errors.
const errorTypeFixture = await readFile(new URL("./fixtures/error-type.xlsx", import.meta.url));

it("imports semantic CALC and SPILL identities from value metadata", async () => {
  const book = await readXlsx(errorTypeFixture, context);
  for (const [row, value] of [[7, "#CALC!"], [13, "#SPILL!"], [2, "#VALUE!"]] as const) {
    expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 0)!.value)
      .toEqual({ kind: "error", value });
  }
});

it.each(["2006", "2008"] as const)("recalculates modern ERROR.TYPE values and preserves live formulas and metadata (%s)", async edition => {
  const input = await readXlsx(errorTypeFixture, context);
  const reference = inspect(errorTypeFixture);
  const expected = input.sheets[0]!.cells.filter(cell => cell.column === 1 && cell.formula);
  let book = input;
  for (let pass = 0; pass < 2; pass++) {
    const calculated = recalculateWorkbook(book, context, true);
    for (const cell of expected) expect(calculated.sheets[0]!.cells.find(c => c.row === cell.row && c.column === 1))
      .toMatchObject({ formula: cell.formula, value: cell.value });
    const bytes = await createXlsxWriter(edition)(calculated, [], context);
    const output = inspect(bytes);
    expect(output.error("A8")).toBe("#CALC!");
    expect(output.error("A14")).toBe("#SPILL!");
    expect(output.error("A3")).toBe("#VALUE!");
    for (const key of ["metadata", "rich", "structures", "types"] as const)
      expect(output[key].children).toEqual(reference[key].children);
    book = await readXlsx(bytes, context);
    for (const cell of input.sheets[0]!.cells) expect(book.sheets[0]!.cells.find(c => c.row === cell.row && c.column === cell.column))
      .toMatchObject({ value: cell.value, ...(cell.formula ? { formula: cell.formula, cachedResult: cell.value } : {}) });
  }
  book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 7 && cell.column === 0 ? { ...cell, value: { kind: "error" as const, value: "#VALUE!" } } : cell) })) };
  const bytes = await createXlsxWriter(edition)(recalculateWorkbook(book, context, true), [], context);
  const output = inspect(bytes);
  expect(output.error("A8")).toBe("#VALUE!");
  expect(attribute(output.cells.find(cell => attribute(cell, "r") === "A8")!, "vm")).toBeUndefined();
  const dependent = output.cells.find(cell => attribute(cell, "r") === "B8")!;
  expect(child(dependent, "f").text).toBe("ERROR.TYPE(A8)");
  expect(child(dependent, "v").text).toBe("3");
});
